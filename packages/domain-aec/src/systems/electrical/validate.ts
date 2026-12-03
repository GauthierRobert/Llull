/** Schema of `doc.systems.electrical` for load-time validation: shape, then references (run -> spec, path -> cable). Malformed slices are rejected, never repaired. */

import { z } from '@core/commands/schema';
import { appendAll } from '@lib/appendAll';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { COMPASS_NAMES } from '../shared/linearRoute';
import { containmentSpecSchema } from './spec/specSchema';
import { CONTAINMENT_TYPES, MAX_DUCT_BANK_WAYS, SEGREGATION_CLASSES } from './model';
import { ductBankSection } from './route/ductBank';
import { extraErrors, extraShape } from './validateExtras';

const point = z.tuple([z.number().finite(), z.number().finite(), z.number().finite()]);
const record = <T extends z.ZodType>(value: T): z.ZodRecord<z.ZodString, T> => z.record(z.string(), value);

const runSchema = z.object({
  id: z.string(),
  specId: z.string(),
  type: z.enum(CONTAINMENT_TYPES),
  widthMm: z.number().positive().optional(),
  heightMm: z.number().positive().optional(),
  ways: z.number().int().min(2).max(MAX_DUCT_BANK_WAYS).optional(),
  size: z.string().optional(),
  start: point,
  legs: z
    .array(
      z.object({
        direction: z.union([z.enum(COMPASS_NAMES), point]),
        length: z.number().positive(),
        widthMm: z.number().positive().optional(),
        size: z.string().optional(),
      }),
    )
    .min(1),
  barriers: z.array(z.number()),
  classes: z.array(z.enum(SEGREGATION_CLASSES)).min(1),
  tierOf: z.string().optional(),
  tier: z.number().optional(),
  fromPortId: z.string().optional(),
  toPortId: z.string().optional(),
  entityIds: z.array(z.string()),
  broken: z.object({ code: z.string(), reason: z.string() }).optional(),
});

const endSchema = z.object({ equipment: z.string().optional(), point: point.optional() });

const cableSchema = z.object({
  id: z.string(),
  tag: z.string().min(1),
  odMm: z.number().positive(),
  bendFactor: z.number().positive(),
  segregation: z.enum(SEGREGATION_CLASSES),
  kgPerM: z.number().positive().optional(),
  type: z.string().optional(),
  from: endSchema,
  to: endSchema,
});

const pathSchema = z.object({
  runIds: z.array(z.string()),
  edgeIds: z.array(z.string()),
  points: z.array(point),
  startDropMm: z.number().nonnegative(),
  endDropMm: z.number().nonnegative(),
  routedLengthMm: z.number().nonnegative(),
});

const sliceSchema = z.object({
  version: z.literal(1),
  specs: record(containmentSpecSchema),
  specOrder: z.array(z.string()),
  runs: record(runSchema),
  runOrder: z.array(z.string()),
  cables: record(cableSchema),
  cableOrder: z.array(z.string()),
  paths: record(pathSchema),
  converted: record(z.array(z.string())),
  ...extraShape,
});

type Slice = z.infer<typeof sliceSchema>;

const RESERVED_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);
const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Both directions of a record + its order list: same ids, no duplicates, `id` equal to the key, no reserved keys. */
function orderErrors(
  root: string,
  label: string,
  records: Readonly<Record<string, { readonly id: string }>>,
  order: readonly string[],
): string[] {
  const errors: string[] = [];
  const listed = new Set(order);
  if (listed.size !== order.length) errors.push(`${root}.${label}Order: duplicate ids`);
  for (const [key, record] of Object.entries(records)) {
    if (RESERVED_KEYS.has(key)) errors.push(`${root}.${label}s.${key}: reserved name`);
    if (record.id !== key) errors.push(`${root}.${label}s.${key}.id: ${record.id} differs from its key`);
    if (!listed.has(key)) errors.push(`${root}.${label}Order: ${key} is missing`);
  }
  for (const id of order) if (records[id] === undefined) errors.push(`${root}.${label}Order: ${id} is not a ${label}`);
  return errors;
}

/** The extra rules of the duct bank and reservation types (the load-time twin of checkRunInput). */
function typeErrors(slice: Slice, run: Slice['runs'][string], root: string): string[] {
  const at = `${root}.runs.${run.id}`;
  if (run.type === 'reservation')
    return run.widthMm === undefined || run.heightMm === undefined ? [`${at}: a reservation needs widthMm and heightMm`] : [];
  if (run.heightMm !== undefined) return [`${at}.heightMm: only a reservation has a height`];
  if (run.type !== 'duct_bank') return run.ways === undefined ? [] : [`${at}.ways: only a duct bank has ways`];
  const spec = slice.specs[run.specId];
  const bank = spec === undefined ? null : ductBankSection(spec as Parameters<typeof ductBankSection>[0], run.size);
  if (spec === undefined) return [];
  if (bank === null) return [`${at}.size: duct bank ${run.size ?? 'none'} is not a configuration of spec ${run.specId}`];
  return run.ways === bank.ways && run.barriers.length === bank.ways - 1
    ? []
    : [`${at}.ways: a ${bank.config.rows} x ${bank.config.columns} duct bank has ${bank.ways} ways and ${bank.ways - 1} way boundaries`];
}

function runErrors(slice: Slice, root: string): string[] {
  const errors: string[] = [];
  const claimed = new Set<string>();
  for (const run of Object.values(slice.runs)) {
    if (slice.specs[run.specId] === undefined) errors.push(`${root}.runs.${run.id}.specId: spec ${run.specId} does not exist`);
    if (run.classes.length !== run.barriers.length + 1)
      errors.push(`${root}.runs.${run.id}.classes: ${run.barriers.length} barrier(s) need ${run.barriers.length + 1} class(es)`);
    appendAll(errors, typeErrors(slice, run, root));
    if (run.tierOf !== undefined && slice.runs[run.tierOf] === undefined)
      errors.push(`${root}.runs.${run.id}.tierOf: run ${run.tierOf} does not exist`);
    const derived = new RegExp(`^${escapeRegExp(run.id)}/(seg|bend|reducer)-\\d+$`);
    for (const entityId of run.entityIds) {
      if (!derived.test(entityId))
        errors.push(`${root}.runs.${run.id}.entityIds: ${entityId} is not a body of this run (<run>/seg|bend|reducer-<n>)`);
      if (claimed.has(entityId)) errors.push(`${root}.runs.${run.id}.entityIds: ${entityId} is listed twice`);
      claimed.add(entityId);
    }
  }
  return errors;
}

function referenceErrors(slice: Slice): string[] {
  const root = 'systems.electrical';
  const errors = [
    ...orderErrors(root, 'spec', slice.specs, slice.specOrder),
    ...orderErrors(root, 'run', slice.runs, slice.runOrder),
    ...orderErrors(root, 'cable', slice.cables, slice.cableOrder),
    ...runErrors(slice, root),
    ...extraErrors(slice, root),
  ];
  for (const id of Object.keys(slice.paths)) if (slice.cables[id] === undefined) errors.push(`${root}.paths.${id}: no such cable`);
  for (const [element, runIds] of Object.entries(slice.converted))
    for (const runId of runIds)
      if (slice.runs[runId] === undefined) errors.push(`${root}.converted.${element}: run ${runId} does not exist`);
  return errors;
}

/** Errors of the raw `systems.electrical` value (empty when absent or valid). */
export function electricalErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(sliceSchema, raw, 'systems.electrical');
  return shape.length > 0 ? shape : referenceErrors(raw as Slice);
}
