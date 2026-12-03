/** `split_duct_run`, `divide_duct_run`, `set_duct_elbow_radius` (FR-S3P-02, FR-HVC-03): Insert Split / Division on a routed duct run, and the elbow radius of a run. */

import { own } from '../../shared/own';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../codes';
import { DUCT_SHAPES, ELBOW_RADIUS_FACTOR_MAX, getHvac, withHvac, type DuctRun } from '../model';
import { withDuctEntities } from './derive';
import { ductGeometry } from './geometry';
import { sectionFromSize } from './sections';
import { splitRunAt } from './splitRun';

const atMmParam = z
  .number()
  .positive()
  .max(1e9)
  .describe(
    'Cut position: distance from the run start along the centreline, mm (corner to corner; on a straight stretch clear of elbows, terminals and components).',
  );

function answer(command: string, doc: Parameters<typeof refuse>[0], result: ReturnType<typeof splitRunAt>, verb: string): CommandResult {
  if ('code' in result) return refuse(doc, command, result.code, result.reason, [], [result.path]);
  const { moved } = result;
  return {
    document: result.document,
    summary: `${verb} run ${result.firstId} at ${+result.cutMm.toFixed(3)} mm: downstream run ${result.secondId} continues in line (${moved.components} component(s), ${moved.terminals} terminal(s), ${moved.branches} branch run(s), ${moved.trapezeServices} trapeze service(s), ${moved.provisions} provision(s) moved).`,
    affected: [
      result.firstId,
      result.secondId,
      ...(getHvac(result.document).runs[result.firstId]?.entityIds ?? []),
      ...(getHvac(result.document).runs[result.secondId]?.entityIds ?? []),
    ],
    data: { firstRunId: result.firstId, secondRunId: result.secondId, atMm: result.cutMm, moved },
  };
}

/**
 * @affects systems.hvac.runs[runId] (truncated at the cut, keeps its id and start), systems.hvac.runs[new id] (the rest, from { run, atMm }), components / terminals / branch runs downstream, derived bodies of both runs
 * @invariant ports and connectivity are kept: the first run keeps its start port, the second takes the end port and any in-line continuation / branches downstream; same system, spec, shape, section, coverings and elbow radius on both halves; ids of the new run are step-scoped (`duct-<step>.<k>`)
 * @failure unknown run -> HVC_RUN_UNKNOWN; atMm outside the run, on an elbow or corner, or a half that does not derive -> HVC_SPLIT_INVALID; inside a component, on a branch or terminal -> HVC_SPLIT_BLOCKED; non-mm document -> HVC_UNITS_UNSUPPORTED
 */
export const splitDuctRun = defineCommand({
  name: 'split_duct_run',
  description:
    'Insert Split: cut a routed duct run into two at a point (atMm from its start along the centreline). The first run keeps its id, start and start connection and ends at the cut; a new run continues in line with the remaining legs, ' +
    'the end port, and the components, terminals and branches downstream. Nothing else changes (same system, spec, shape, size, coverings, elbow radius), so sizing, pressure drop and checks give the same totals. Use divide_duct_run to change size / shape / spec at the cut. ' +
    'data = { firstRunId, secondRunId, atMm, moved { components, terminals, branches, trapezeServices, provisions } }.',
  params: z.object({ runId: z.string().min(1).describe('Id of the duct run to split.'), atMm: atMmParam }),
  run: (doc, { runId, atMm }): CommandResult =>
    doc.units !== 'mm'
      ? refuse(doc, 'split_duct_run', 'HVC_UNITS_UNSUPPORTED', 'the document is not in mm')
      : answer('split_duct_run', doc, splitRunAt(doc, runId, atMm), 'Split'),
});

/**
 * @affects as split_duct_run, plus the downstream run's shape / section / specId
 * @invariant the downstream run keeps the upstream connection as an in-line continuation, so the transition is the existing in-line one (spec transition row of the upstream shape; its loss C x the larger velocity pressure in hvac_pressure_drop, counted by hvac_takeoff); a size change resets nothing else; a shape change without a size leaves the section "auto" (size_ducts)
 * @failure as split_duct_run; unknown spec -> HVC_SPEC_UNKNOWN; shape not in the spec -> HVC_ROUTE_INVALID; size not in the spec -> HVC_SIZE_NOT_IN_SPEC; a change without a transition row in the upstream spec -> HVC_NO_FITTING; nothing to change -> HVC_ROUTE_INVALID
 */
export const divideDuctRun = defineCommand({
  name: 'divide_duct_run',
  description:
    'Division: a run change at a point. Splits a routed duct run at atMm (as split_duct_run) and gives the downstream run a different size, shape and / or spec; the in-line transition is automatic (needs a transition row in the upstream spec; ' +
    'hvac_pressure_drop and hvac_takeoff then count it). size is a spec size of the downstream shape: { diameterMm } | { widthMm, depthMm } | { majorMm, minorMm }; a new shape without size leaves the downstream section "auto" for size_ducts. ' +
    'data = { firstRunId, secondRunId, atMm, moved }.',
  params: z.object({
    runId: z.string().min(1).describe('Id of the duct run to divide.'),
    atMm: atMmParam,
    shape: z.enum(DUCT_SHAPES).describe('Shape of the downstream run (default: unchanged).').optional(),
    size: z
      .object({
        diameterMm: z.number().describe('Round diameter, mm.').optional(),
        widthMm: z.number().describe('Rectangular width, mm.').optional(),
        depthMm: z.number().describe('Rectangular depth, mm.').optional(),
        majorMm: z.number().describe('Flat-oval major axis, mm.').optional(),
        minorMm: z.number().describe('Flat-oval minor axis, mm.').optional(),
      })
      .describe('Spec size of the downstream run (of its shape).')
      .optional(),
    specId: z.string().min(1).describe('HVAC spec of the downstream run (default: unchanged).').optional(),
  }),
  run: (doc, { runId, atMm, shape, size, specId }): CommandResult => {
    const fail = (code: string, reason: string, path: string): CommandResult => refuse(doc, 'divide_duct_run', code, reason, [], [path]);
    if (doc.units !== 'mm') return refuse(doc, 'divide_duct_run', 'HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
    if (shape === undefined && size === undefined && specId === undefined)
      return fail('HVC_ROUTE_INVALID', 'give shape, size and / or specId to change at the cut', 'size');
    const run = own(getHvac(doc).runs, runId);
    if (run === undefined) return fail('HVC_RUN_UNKNOWN', `no duct run ${runId}`, 'runId');
    const section = size === undefined ? undefined : sectionFromSize(shape ?? run.shape, size);
    if (typeof section === 'string') return fail('HVC_ROUTE_INVALID', section, 'size');
    return answer('divide_duct_run', doc, splitRunAt(doc, runId, atMm, { shape, section, specId }), 'Divided');
  },
});

/**
 * @affects systems.hvac.runs[runId].elbowRadiusFactor and the derived bodies of the run
 * @invariant the factor replaces the spec row radiusFactor for every turn of the run (the elbow loss coefficient stays the spec row's); omitted radiusFactor returns to the spec row; every turn must still derive (legs longer than the tangents)
 * @failure unknown run -> HVC_RUN_UNKNOWN; legs too short for the new radius -> HVC_ROUTE_INVALID; no change -> unchanged document; non-mm document -> HVC_UNITS_UNSUPPORTED
 */
export const setDuctElbowRadius = defineCommand({
  name: 'set_duct_elbow_radius',
  description:
    `Set the elbow radius of a duct run: radiusFactor x the duct dimension in the turn plane (centreline radius; 1.5 is a typical smooth radius, up to ${ELBOW_RADIUS_FACTOR_MAX}), replacing the spec row radiusFactor for every turn of the run. ` +
    'Omit radiusFactor to go back to the spec row. The elbow loss coefficient stays the spec row value. Legs must stay longer than the elbow tangents. data = { runId, radiusFactor | null, elbows: [{ corner, radiusMm }] }.',
  params: z.object({
    runId: z.string().min(1).describe('Id of the duct run.'),
    radiusFactor: z
      .number()
      .positive()
      .max(ELBOW_RADIUS_FACTOR_MAX)
      .describe('Radius / duct dimension; omit to use the spec row again.')
      .optional(),
  }),
  run: (doc, { runId, radiusFactor }): CommandResult => {
    const fail = (code: string, reason: string, path: string): CommandResult =>
      refuse(doc, 'set_duct_elbow_radius', code, reason, [], [path]);
    if (doc.units !== 'mm') return refuse(doc, 'set_duct_elbow_radius', 'HVC_UNITS_UNSUPPORTED', 'the document is not in mm');
    const hvac = getHvac(doc);
    const run = own(hvac.runs, runId);
    if (run === undefined) return fail('HVC_RUN_UNKNOWN', `no duct run ${runId}`, 'runId');
    if (run.elbowRadiusFactor === radiusFactor)
      return { document: doc, summary: `Run ${runId} already has that elbow radius; unchanged.`, affected: [] };
    const { elbowRadiusFactor: previous, ...rest } = run;
    void previous;
    const next: DuctRun = { ...rest, ...(radiusFactor === undefined ? {} : { elbowRadiusFactor: radiusFactor }) };
    const spec = own(hvac.specs, run.specId);
    const geometry = spec === undefined ? undefined : ductGeometry(next, spec);
    if (geometry !== undefined && !geometry.ok) return fail(geometry.code, geometry.reason, 'radiusFactor');
    const document = withDuctEntities(withHvac(doc, { ...hvac, runs: { ...hvac.runs, [runId]: next } }), runId);
    const entityIds = own(getHvac(document).runs, runId)?.entityIds ?? [];
    return {
      document,
      summary: `Run ${runId}: elbow radius ${radiusFactor === undefined ? 'from the spec row' : `${radiusFactor} x the duct dimension`}${geometry?.ok === true ? ` (${geometry.elbows.length} elbow(s))` : ''}.`,
      affected: [runId, ...entityIds],
      data: {
        runId,
        radiusFactor: radiusFactor ?? null,
        elbows: geometry?.ok === true ? geometry.elbows.map((elbow) => ({ corner: elbow.index, radiusMm: elbow.radiusMm })) : [],
      },
    };
  },
});
