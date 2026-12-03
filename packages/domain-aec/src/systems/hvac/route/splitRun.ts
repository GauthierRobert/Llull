/**
 * Splitting a routed duct run at a point (Insert Split / Division, FR-S3P-02, FR-HVC-03): the original run keeps its id, start and start connection and ends at the cut; a new run
 * continues in line from the cut (`from: { run, atMm: cut }`) with the remaining legs, the end port, the components, terminals and branches downstream of the cut.
 * @invariant the cut lies on a straight stretch clear of every elbow and not inside a component; both halves must derive (spec elbows, tangents); a division changes shape / size / spec of the downstream run and needs the spec transition row; connectivity, ports and ids of everything not downstream are untouched
 */

import { own } from '../../shared/own';
import type { CadDocument } from '@core/model/types';
import { nextId } from '@lib/id';
import { len3, sub3 } from '@lib/vec3';
import { getHvac, withHvac, type DuctLeg, type DuctRun, type DuctSection, type DuctShape, type HvacSlice } from '../model';
import { withDuctsEntities } from './derive';
import { moveDownstreamReferences } from './splitReferences';
import { ductGeometry, fittingOf, onStraight, pointAlong } from './geometry';
import { sectionInSpec } from './sections';

export interface RunChange {
  readonly shape?: DuctShape | undefined;
  readonly section?: DuctSection | undefined;
  readonly specId?: string | undefined;
}

export type SplitFailure = { readonly code: string; readonly reason: string; readonly path: string };

export interface SplitResult {
  readonly document: CadDocument;
  readonly firstId: string;
  readonly secondId: string;
  readonly cutMm: number;
  readonly moved: {
    readonly components: number;
    readonly terminals: number;
    readonly branches: number;
    readonly trapezeServices: number;
    readonly provisions: number;
  };
}

const CUT_EPSILON_MM = 1e-6;

/** The legs before and after a cut at `atMm` (corner-to-corner distance), or the corner the cut sits on. */
function cutLegs(legs: readonly DuctLeg[], atMm: number): { first: DuctLeg[]; second: DuctLeg[] } | null {
  let start = 0;
  for (const [index, leg] of legs.entries()) {
    const end = start + leg.length;
    if (atMm > start + CUT_EPSILON_MM && atMm < end - CUT_EPSILON_MM)
      return {
        first: [...legs.slice(0, index), { ...leg, length: atMm - start }],
        second: [{ ...leg, length: end - atMm }, ...legs.slice(index + 1)],
      };
    start = end;
  }
  return null;
}

/** The slice with everything downstream of the cut moved onto the new run; counts what moved. */
function movedDownstream(
  hvac: HvacSlice,
  run: DuctRun,
  secondId: string,
  cutMm: number,
): { hvac: HvacSlice; moved: Pick<SplitResult['moved'], 'components' | 'terminals' | 'branches'> } {
  const components = Object.fromEntries(
    Object.entries(hvac.components).map(([id, component]) => [
      id,
      component.runId === run.id && component.atMm >= cutMm - CUT_EPSILON_MM
        ? { ...component, runId: secondId, atMm: component.atMm - cutMm }
        : component,
    ]),
  );
  const terminals = Object.fromEntries(
    Object.entries(hvac.terminals).map(([id, terminal]) => [
      id,
      terminal.runId === run.id && terminal.atMm > cutMm + CUT_EPSILON_MM
        ? { ...terminal, runId: secondId, atMm: terminal.atMm - cutMm }
        : terminal,
    ]),
  );
  const runs = Object.fromEntries(
    Object.entries(hvac.runs).map(([id, other]) => [
      id,
      other.from.kind === 'run' && other.from.runId === run.id && other.from.atMm > cutMm + CUT_EPSILON_MM
        ? { ...other, from: { kind: 'run' as const, runId: secondId, atMm: other.from.atMm - cutMm } }
        : other,
    ]),
  );
  const count = (before: Readonly<Record<string, object>>, after: Readonly<Record<string, object>>): number =>
    Object.keys(after).filter((id) => before[id] !== after[id]).length;
  return {
    hvac: { ...hvac, components, terminals, runs },
    moved: {
      components: count(hvac.components, components),
      terminals: count(hvac.terminals, terminals),
      branches: count(hvac.runs, runs),
    },
  };
}

/** Why the cut cannot be made at `atMm`, or null. */
function blocked(hvac: HvacSlice, run: DuctRun, atMm: number): SplitFailure | null {
  const straddles = Object.values(hvac.components).find(
    (component) =>
      component.runId === run.id && component.atMm < atMm - CUT_EPSILON_MM && component.atMm + component.lengthMm > atMm + CUT_EPSILON_MM,
  );
  if (straddles !== undefined)
    return {
      code: 'HVC_SPLIT_BLOCKED',
      reason: `the cut is inside ${straddles.type} ${straddles.id} (${straddles.atMm} .. ${straddles.atMm + straddles.lengthMm} mm)`,
      path: 'atMm',
    };
  const branch = Object.values(hvac.runs).find(
    (other) => other.from.kind === 'run' && other.from.runId === run.id && Math.abs(other.from.atMm - atMm) <= CUT_EPSILON_MM,
  );
  if (branch !== undefined)
    return { code: 'HVC_SPLIT_BLOCKED', reason: `run ${branch.id} branches off exactly at ${atMm} mm: cut elsewhere`, path: 'atMm' };
  const terminal = Object.values(hvac.terminals).find(
    (candidate) => candidate.runId === run.id && Math.abs(candidate.atMm - atMm) <= CUT_EPSILON_MM,
  );
  if (terminal !== undefined)
    return { code: 'HVC_SPLIT_BLOCKED', reason: `terminal ${terminal.id} sits exactly at ${atMm} mm: cut elsewhere`, path: 'atMm' };
  return null;
}

/** Splits `runId` at `atMm`; an optional `change` is applied to the downstream run (a division). */
export function splitRunAt(doc: CadDocument, runId: string, atMm: number, change: RunChange = {}): SplitResult | SplitFailure {
  const hvac = getHvac(doc);
  const run = own(hvac.runs, runId);
  if (run === undefined) return { code: 'HVC_RUN_UNKNOWN', reason: `no duct run ${runId}`, path: 'runId' };
  const spec = own(hvac.specs, run.specId);
  if (spec === undefined) return { code: 'HVC_SPEC_UNKNOWN', reason: `spec ${run.specId} is not in the document`, path: 'runId' };
  const geometry = ductGeometry(run, spec);
  if (!geometry.ok) return { code: geometry.code, reason: `run ${runId} does not derive: ${geometry.reason}`, path: 'runId' };
  if (!(atMm > CUT_EPSILON_MM) || !(atMm < geometry.lengthMm - CUT_EPSILON_MM))
    return { code: 'HVC_SPLIT_INVALID', reason: `atMm must be inside the run: (0, ${+geometry.lengthMm.toFixed(3)}) mm`, path: 'atMm' };
  if (!onStraight(geometry, atMm))
    return {
      code: 'HVC_SPLIT_INVALID',
      reason: `atMm ${atMm} is on an elbow (or its tangents) of run ${runId}: cut on a straight stretch`,
      path: 'atMm',
    };
  const legs = cutLegs(run.legs, atMm);
  if (legs === null) return { code: 'HVC_SPLIT_INVALID', reason: `atMm ${atMm} is at a corner of run ${runId}`, path: 'atMm' };
  const stop = blocked(hvac, run, atMm);
  if (stop !== null) return stop;
  const secondSpec = change.specId === undefined ? spec : own(hvac.specs, change.specId);
  if (secondSpec === undefined) return { code: 'HVC_SPEC_UNKNOWN', reason: `no spec ${change.specId}`, path: 'specId' };
  const shape = change.shape ?? run.shape;
  if (!secondSpec.shapes.includes(shape))
    return { code: 'HVC_ROUTE_INVALID', reason: `spec ${secondSpec.id} has no ${shape} ducts`, path: 'shape' };
  const section: DuctSection | 'auto' = change.section ?? (change.shape !== undefined && change.shape !== run.shape ? 'auto' : run.section);
  if (section !== 'auto' && !sectionInSpec(secondSpec, section))
    return { code: 'HVC_SIZE_NOT_IN_SPEC', reason: `size is not in spec ${secondSpec.id}`, path: 'size' };
  const changed = shape !== run.shape || secondSpec.id !== run.specId || JSON.stringify(section) !== JSON.stringify(run.section);
  if (changed && fittingOf(spec, ['transition'], run.shape) === undefined)
    return {
      code: 'HVC_NO_FITTING',
      reason: `spec ${spec.id} has no transition row for ${run.shape} ducts (the change at ${atMm} mm needs one)`,
      path: 'runId',
    };
  const cutPoint = pointAlong(geometry, atMm).point;
  const secondId = nextId('duct');
  const { toPortId, ...firstBase } = run;
  const first: DuctRun = { ...firstBase, legs: legs.first };
  const second: DuctRun = {
    id: secondId,
    systemId: run.systemId,
    specId: secondSpec.id,
    shape,
    section,
    start: cutPoint,
    from: { kind: 'run', runId: run.id, atMm },
    legs: legs.second,
    entityIds: [],
    ...(run.insulationId === undefined ? {} : { insulationId: run.insulationId }),
    ...(run.liningId === undefined ? {} : { liningId: run.liningId }),
    ...(run.elbowRadiusFactor === undefined ? {} : { elbowRadiusFactor: run.elbowRadiusFactor }),
    ...(toPortId === undefined ? {} : { toPortId }),
  };
  for (const half of [first, second]) {
    const halfSpec = half === first ? spec : secondSpec;
    const derived = ductGeometry(half, halfSpec);
    if (!derived.ok)
      return {
        code: 'HVC_SPLIT_INVALID',
        reason: `the ${half === first ? 'upstream' : 'downstream'} half does not derive: ${derived.reason}`,
        path: 'atMm',
      };
  }
  if (len3(sub3(cutPoint, first.start)) < CUT_EPSILON_MM)
    return { code: 'HVC_SPLIT_INVALID', reason: 'the cut is on the run start', path: 'atMm' };
  const { hvac: moved, moved: counts } = movedDownstream(hvac, run, secondId, atMm);
  const runs = { ...moved.runs, [run.id]: first, [secondId]: second };
  const index = moved.runOrder.indexOf(run.id);
  const runOrder = [...moved.runOrder.slice(0, index + 1), secondId, ...moved.runOrder.slice(index + 1)];
  const next = withDuctsEntities(withHvac(doc, { ...moved, runs, runOrder }), [run.id, secondId]);
  const references = moveDownstreamReferences(next, run.id, secondId, atMm, geometry);
  return {
    document: references.document,
    firstId: run.id,
    secondId,
    cutMm: atMm,
    moved: { ...counts, trapezeServices: references.services, provisions: references.provisions },
  };
}
