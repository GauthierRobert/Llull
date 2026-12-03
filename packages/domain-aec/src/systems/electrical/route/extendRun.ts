/**
 * `route_containment` with `from: { run, end }`: appends legs to a run at its start or end, so the turn is a bend of the spec inside one run (the way runs
 * are continued; runs meeting at an angle are refused). The run keeps its id, so stored cable paths through it stay valid: extended at the start the legs are
 * renumbered and the edge ids of the stored paths through the run are renumbered with them.
 */

import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import type { Vec3 } from '@core/model/vectors';
import { refuse } from '../codes';
import { buildGraph } from '../graph/containmentGraph';
import { newRunJunctionProblem } from '../graph/junctionFittings';
import {
  getElectrical,
  withElectrical,
  type ContainmentRun,
  type ContainmentSpec,
  type ContainmentType,
  type ElectricalSlice,
  type RunLeg,
  type SegregationClass,
} from '../model';
import { walkLegs, type Compass } from '../../shared/linearRoute';
import { withRunEntities } from './derive';
import { legSectionProblem } from './legChecks';
import { legSections } from './legSections';
import { runGeometry } from './runGeometry';

export interface ExtendInput {
  readonly specId: string;
  readonly type: ContainmentType;
  readonly widthMm?: number | undefined;
  readonly size?: string | undefined;
  readonly segregation?: SegregationClass | undefined;
  readonly classes?: readonly SegregationClass[] | undefined;
  readonly barriers?: readonly number[] | undefined;
  readonly legs: readonly RunLeg[];
  readonly tiers?: unknown;
  readonly runId: string;
  readonly end: 'start' | 'end';
}

const NEGATED: Readonly<Record<Compass, Compass>> = { '+X': '-X', '-X': '+X', '+Y': '-Y', '-Y': '+Y', '+Z': '-Z', '-Z': '+Z' };
const negate = (direction: RunLeg['direction']): RunLeg['direction'] =>
  typeof direction === 'string' ? NEGATED[direction] : (direction.map((v) => -v) as unknown as Vec3);

/** The stored paths with the leg number of every edge of `runId` raised by `shift` (legs added at the start of the run). */
function shiftPaths(paths: ElectricalSlice['paths'], runId: string, shift: number): ElectricalSlice['paths'] {
  if (shift === 0) return paths;
  const prefix = `${runId}/s`;
  const moved = (id: string): string =>
    id.startsWith(prefix) ? id.replace(/^(.*\/s)(\d+)/, (_, head: string, leg: string) => `${head}${Number(leg) + shift}`) : id;
  return Object.fromEntries(Object.entries(paths).map(([cableId, path]) => [cableId, { ...path, edgeIds: path.edgeIds.map(moved) }]));
}

interface Problem {
  readonly code: string;
  readonly reason: string;
  readonly path: string;
}

/** Why `input` cannot extend `run`, or null. */
function extendProblem(electrical: ElectricalSlice, run: ContainmentRun, spec: ContainmentSpec, input: ExtendInput): Problem | null {
  const problem = (code: string, reason: string, paths: string[] = []): Problem => ({ code, reason, path: paths[0] ?? '' });
  if (run.tier !== undefined || run.tierOf !== undefined || Object.values(electrical.runs).some((other) => other.tierOf === run.id))
    return problem('ELC_TIERS_UNSUPPORTED', `run ${run.id} is part of a tier stack: extending one run would leave the other tiers behind`, [
      'from.run',
    ]);
  if (input.specId !== run.specId || input.type !== run.type)
    return problem(
      'ELC_ROUTE_INVALID',
      `run ${run.id} is a ${run.type} of spec ${run.specId}: give the same specId and type to extend it`,
      ['specId'],
    );
  if (run.barriers.length > 0 || input.barriers?.length || (input.classes !== undefined && input.classes.join() !== run.classes.join()))
    return problem('ELC_ROUTE_INVALID', 'a run with barriers cannot be extended, and barriers / classes must match the run', ['barriers']);
  if (input.segregation !== undefined && input.segregation !== run.classes[0])
    return problem('ELC_ROUTE_INVALID', `run ${run.id} is class ${run.classes[0] ?? '?'}: its extension cannot be ${input.segregation}`, [
      'segregation',
    ]);
  if (input.tiers !== undefined) return problem('ELC_TIERS_UNSUPPORTED', 'an extension cannot be tiered', ['tiers']);
  if (input.legs.length === 0) return problem('ELC_ROUTE_INVALID', 'give at least one leg', ['legs']);
  const atEnd = legSections(run).at(input.end === 'end' ? -1 : 0);
  if ((input.widthMm !== undefined && input.widthMm !== atEnd?.widthMm) || (input.size !== undefined && input.size !== atEnd?.size))
    return problem(
      'ELC_ROUTE_INVALID',
      `the run is ${atEnd?.size ?? `${atEnd?.widthMm ?? '?'} mm`} at its ${input.end}: change the section with a leg widthMm / size`,
      ['widthMm'],
    );
  const sectionProblem = legSectionProblem(spec, run.type, input.legs, 0);
  if (sectionProblem !== null) return problem('ELC_ROUTE_INVALID', sectionProblem, ['legs']);
  if (input.end === 'start' && input.legs.some((leg) => leg.widthMm !== undefined || leg.size !== undefined))
    return problem(
      'ELC_ROUTE_INVALID',
      'a section change cannot be given on legs added at the start: extend at the end or change the run width',
      ['legs'],
    );
  return null;
}

export function extendRun(doc: CadDocument, input: ExtendInput): CommandResult {
  const fail = (code: string, reason: string, paths: string[] = []): CommandResult =>
    refuse(doc, 'route_containment', code, reason, [input.runId], paths);
  const electrical = getElectrical(doc);
  const run = electrical.runs[input.runId];
  const spec = run === undefined ? undefined : electrical.specs[run.specId];
  if (run === undefined || spec === undefined) return fail('ELC_ROUTE_INVALID', `no run ${input.runId} to extend`, ['from.run']);
  const invalid = extendProblem(electrical, run, spec, input);
  if (invalid !== null) return fail(invalid.code, invalid.reason, [invalid.path]);
  let extended: ContainmentRun;
  if (input.end === 'end') {
    const { toPortId, ...open } = run;
    void toPortId;
    extended = { ...open, legs: [...run.legs, ...input.legs] };
  } else {
    const walked = walkLegs(run.start, input.legs);
    if (!walked.ok) return fail('ELC_ROUTE_INVALID', walked.reason, ['legs']);
    const reversed = [...input.legs].reverse().map((leg): RunLeg => ({ direction: negate(leg.direction), length: leg.length }));
    const first = legSections(run)[0];
    const { widthMm: oldWidth, size: oldSize, fromPortId, ...rest } = run;
    void oldWidth;
    void oldSize;
    void fromPortId;
    extended = {
      ...rest,
      ...(first?.widthMm === undefined ? {} : { widthMm: first.widthMm }),
      ...(first?.size === undefined ? {} : { size: first.size }),
      start: walked.points.at(-1) as Vec3,
      legs: [...reversed, ...run.legs],
    };
  }
  const geometry = runGeometry(extended, spec);
  if (!geometry.ok) return fail(geometry.code, geometry.reason, ['legs']);
  const shift = input.end === 'start' ? input.legs.length : 0;
  let next = withElectrical(doc, {
    ...electrical,
    runs: { ...electrical.runs, [run.id]: extended },
    paths: shiftPaths(electrical.paths, run.id, shift),
  });
  const problem = newRunJunctionProblem(getElectrical(next), buildGraph(getElectrical(next)), new Set([run.id]));
  if (problem !== null) return fail('ELC_NO_FITTING', problem.reason);
  next = withRunEntities(next, run.id);
  const stored = getElectrical(next).runs[run.id] as ContainmentRun;
  const length = geometry.segments.reduce((sum, segment) => sum + segment.lengthMm, 0);
  return {
    document: next,
    summary: `Extended ${run.type} ${run.id} at its ${input.end} by ${input.legs.length} leg(s): now ${geometry.segments.length} segment(s), ${geometry.bends.length} bend(s), ${+length.toFixed(3)} mm corner to corner${input.end === 'start' ? '; the edge ids of stored cable paths through it were renumbered' : ''}.`,
    affected: [run.id, ...stored.entityIds],
    data: {
      runs: [{ id: run.id, tier: run.tier ?? null, entityIds: stored.entityIds }],
      bends: geometry.bends.map((bend) => ({
        corner: bend.index,
        angleDeg: bend.angleDeg,
        plane: bend.plane,
        radiusMm: bend.radiusMm,
        tangentMm: bend.tangentMm,
      })),
      reducers: geometry.reducers.map((reducer) => ({ leg: reducer.index, lengthMm: reducer.lengthMm })),
      junctions: [],
      lengthMm: length,
    },
  };
}
