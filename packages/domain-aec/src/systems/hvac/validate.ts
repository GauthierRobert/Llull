/** Schema of `doc.systems.hvac` for load-time validation: shape, then references (run -> spec / system / parent run, component / terminal -> run). Malformed slices are rejected, never repaired. */

import { own } from '../shared/own';
import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { COMPASS_NAMES } from '../shared/linearRoute';
import { orderErrors } from '../shared/orderErrors';
import { hvacSpecSchema } from './spec/specSchema';
import type { FanData, HvacSpec } from './model';
import {
  AIRFLOW_BASES,
  SHARE_WEIGHT_MAX,
  SHARE_WEIGHT_MIN,
  COMPONENT_TYPES,
  DUCT_SHAPES,
  ELBOW_RADIUS_FACTOR_MAX,
  SIZING_METHODS,
  SYSTEM_TYPES,
  TERMINAL_TYPES,
} from './model';
import { coveringProblem } from './flow/covering';
import { fanProblem } from './fan/operatingPoint';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);
const positive = z.number().positive().finite();

const sectionSchema = z.union([
  z.object({ shape: z.literal('round'), diameterMm: positive }),
  z.object({ shape: z.literal('rect'), widthMm: positive, depthMm: positive }),
  z.object({ shape: z.literal('flat_oval'), majorMm: positive, minorMm: positive }),
]);

const lossSchema = z.union([
  z.object({ kind: z.literal('coefficient'), c: z.number().nonnegative(), source: z.string().optional() }),
  z.object({ kind: z.literal('rated'), dpPa: z.number().nonnegative(), atM3s: positive, source: z.string().optional() }),
]);

const runSchema = z.object({
  id: z.string(),
  systemId: z.string(),
  specId: z.string(),
  shape: z.enum(DUCT_SHAPES),
  section: z.union([z.literal('auto'), sectionSchema]),
  start: point,
  from: z.union([
    z.object({ kind: z.literal('port'), portId: z.string() }),
    z.object({ kind: z.literal('point') }),
    z.object({ kind: z.literal('run'), runId: z.string(), atMm: positive }),
  ]),
  toPortId: z.string().optional(),
  insulationId: z.string().optional(),
  liningId: z.string().optional(),
  elbowRadiusFactor: z.number().positive().max(ELBOW_RADIUS_FACTOR_MAX).optional(),
  legs: z.array(z.object({ direction: z.union([z.enum(COMPASS_NAMES), point]), length: positive })).min(1),
  entityIds: z.array(z.string()),
  broken: z.object({ code: z.string(), reason: z.string() }).optional(),
});

const curvePoints = z.array(z.tuple([z.number().finite().nonnegative(), z.number().finite().nonnegative()])).min(2);

const fanSchema = z
  .object({
    curve: curvePoints,
    powerCurve: curvePoints.optional(),
    efficiency: z.number().positive().max(1).optional(),
    source: z.string().optional(),
  })
  .strict();

const requirementSchema = z.object({
  id: z.string(),
  systemId: z.string(),
  spaceId: z.string(),
  basis: z.enum(AIRFLOW_BASES),
  values: record(z.number().finite()),
  areaM2: positive,
  volumeM3: positive,
  flowM3s: positive,
  shares: record(z.number().min(SHARE_WEIGHT_MIN).max(SHARE_WEIGHT_MAX)).optional(),
});

const sliceSchema = z.object({
  version: z.literal(1),
  specs: record(hvacSpecSchema),
  specOrder: z.array(z.string()),
  systems: record(
    z.object({
      id: z.string(),
      name: z.string(),
      type: z.enum(SYSTEM_TYPES),
      air: z.object({ temperatureC: z.number().min(-60).max(200).optional(), altitudeM: z.number().min(-500).max(9000).optional() }),
    }),
  ),
  systemOrder: z.array(z.string()),
  runs: record(runSchema),
  runOrder: z.array(z.string()),
  components: record(
    z.object({
      id: z.string(),
      runId: z.string(),
      atMm: positive,
      type: z.enum(COMPONENT_TYPES),
      lengthMm: positive,
      loss: lossSchema.optional(),
      fireRatingMin: z.number().nonnegative().optional(),
      fan: fanSchema.optional(),
    }),
  ),
  componentOrder: z.array(z.string()),
  terminals: record(
    z.object({
      id: z.string(),
      systemId: z.string(),
      runId: z.string(),
      atMm: positive,
      type: z.enum(TERMINAL_TYPES),
      designFlowM3s: positive,
      loss: lossSchema.optional(),
      spaceId: z.string().optional(),
    }),
  ),
  terminalOrder: z.array(z.string()),
  sizing: record(
    z.object({
      method: z.enum(SIZING_METHODS),
      targetPaPerM: positive.optional(),
      maxVelocityMs: positive.optional(),
      minVelocityMs: positive.optional(),
    }),
  ),
  requirements: record(requirementSchema).optional(),
});

type Slice = z.infer<typeof sliceSchema>;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Corner-to-corner length of a run: the sum of its legs. */
const runLength = (run: Slice['runs'][string]): number => run.legs.reduce((sum, leg) => sum + leg.length, 0);

/** Whether following `from.runId` links from `runId` comes back to it (a loop of runs starting on each other). */
function startsDownstream(slice: Slice, runId: string): boolean {
  const seen = new Set<string>([runId]);
  let current = own(slice.runs, runId);
  while (current?.from.kind === 'run') {
    const next = current.from.runId;
    if (seen.has(next)) return next === runId;
    seen.add(next);
    current = own(slice.runs, next);
  }
  return false;
}

function runErrors(slice: Slice, root: string): string[] {
  const errors: string[] = [];
  const claimed = new Set<string>();
  for (const run of Object.values(slice.runs)) {
    if (own(slice.specs, run.specId) === undefined) errors.push(`${root}.runs.${run.id}.specId: spec ${run.specId} does not exist`);
    if (own(slice.systems, run.systemId) === undefined)
      errors.push(`${root}.runs.${run.id}.systemId: system ${run.systemId} does not exist`);
    if (run.section !== 'auto' && run.section.shape !== run.shape)
      errors.push(`${root}.runs.${run.id}.section: shape differs from the run shape`);
    const spec = own(slice.specs, run.specId) as HvacSpec | undefined;
    const insulation = spec === undefined ? null : coveringProblem({ insulationId: run.insulationId }, spec, 'auto');
    if (insulation !== null) errors.push(`${root}.runs.${run.id}.insulationId: ${insulation}`);
    const lining = spec === undefined ? null : coveringProblem({ liningId: run.liningId }, spec, run.section);
    if (lining !== null) errors.push(`${root}.runs.${run.id}.liningId: ${lining}`);
    if (run.from.kind === 'run') {
      const parent = own(slice.runs, run.from.runId);
      if (parent === undefined) errors.push(`${root}.runs.${run.id}.from.runId: run ${run.from.runId} does not exist`);
      else if (startsDownstream(slice, run.id)) errors.push(`${root}.runs.${run.id}.from.runId: the runs start on each other in a loop`);
      else if (run.from.atMm > runLength(parent) + 1e-6)
        errors.push(`${root}.runs.${run.id}.from.atMm: beyond the end of run ${parent.id}`);
    }
    const derived = new RegExp(`^${escapeRegExp(run.id)}/(seg-\\d+|elbow-\\d+|comp-.+|term-.+)$`);
    for (const entityId of run.entityIds) {
      if (!derived.test(entityId)) errors.push(`${root}.runs.${run.id}.entityIds: ${entityId} is not a body of this run`);
      if (claimed.has(entityId)) errors.push(`${root}.runs.${run.id}.entityIds: ${entityId} is listed twice`);
      claimed.add(entityId);
    }
  }
  return errors;
}

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.hvac';
  const errors = [
    ...orderErrors(root, 'spec', slice.specs, slice.specOrder),
    ...orderErrors(root, 'system', slice.systems, slice.systemOrder),
    ...orderErrors(root, 'run', slice.runs, slice.runOrder),
    ...orderErrors(root, 'component', slice.components, slice.componentOrder),
    ...orderErrors(root, 'terminal', slice.terminals, slice.terminalOrder),
    ...runErrors(slice, root),
  ];
  for (const component of Object.values(slice.components)) {
    const run = own(slice.runs, component.runId);
    if (run === undefined) errors.push(`${root}.components.${component.id}.runId: run ${component.runId} does not exist`);
    else if (component.atMm > runLength(run) + 1e-6)
      errors.push(`${root}.components.${component.id}.atMm: beyond the end of run ${run.id}`);
  }
  for (const component of Object.values(slice.components))
    if ((component.type === 'fan') !== (component.fan !== undefined))
      errors.push(`${root}.components.${component.id}.fan: exactly the fan components carry fan data`);
    else if (component.fan !== undefined) {
      const problem = fanProblem(component.fan as FanData);
      if (problem !== null) errors.push(`${root}.components.${component.id}.fan: ${problem}`);
    }
  for (const [key, requirement] of Object.entries(slice.requirements ?? {})) {
    if (key !== `${requirement.systemId}/${requirement.spaceId}` || key !== requirement.id)
      errors.push(`${root}.requirements.${key}.id: must be <systemId>/<spaceId>`);
    if (own(slice.systems, requirement.systemId) === undefined)
      errors.push(`${root}.requirements.${key}.systemId: system ${requirement.systemId} does not exist`);
    for (const terminalId of Object.keys(requirement.shares ?? {})) {
      const terminal = own(slice.terminals, terminalId);
      if (terminal === undefined) errors.push(`${root}.requirements.${key}.shares.${terminalId}: no such terminal`);
      else if (terminal.systemId !== requirement.systemId || terminal.spaceId !== requirement.spaceId)
        errors.push(
          `${root}.requirements.${key}.shares.${terminalId}: terminal does not serve ${requirement.spaceId} in ${requirement.systemId}`,
        );
    }
  }
  for (const terminal of Object.values(slice.terminals)) {
    const run = own(slice.runs, terminal.runId);
    if (run?.systemId !== terminal.systemId)
      errors.push(`${root}.terminals.${terminal.id}.runId: run ${terminal.runId} is not a run of system ${terminal.systemId}`);
    else if (terminal.atMm > runLength(run) + 1e-6) errors.push(`${root}.terminals.${terminal.id}.atMm: beyond the end of run ${run.id}`);
  }
  for (const systemId of Object.keys(slice.sizing))
    if (own(slice.systems, systemId) === undefined) errors.push(`${root}.sizing.${systemId}: no such system`);
  return errors;
}

/** Errors of the raw `systems.hvac` value (empty when absent or valid). */
export function hvacErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.hvac');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}
