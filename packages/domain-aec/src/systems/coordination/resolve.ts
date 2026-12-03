/**
 * Object references of the coordination commands: an entity id, a building element id, a plant tag or plant object id, or the id of a routed line,
 * tie-in, inline component, P&ID instrument, containment run or duct run. `resolveObject` returns the canonical id the status is keyed by; `watchedValues` lists the records of the
 * document that stand for that object, so the lock guard can tell by reference whether a command changed it.
 */

import { getBuilding } from '@aec/building/model';
import { getPlantData, own } from '@aec/plant/data/model';
import { elementOf, foreignTagHolders, resolveTarget } from '@aec/plant/data/providers';
import { objectByRef, objectRegistry } from '@aec/plant/data/registry';
import { getPid } from '@aec/plant/pid/state';
import { getPiping } from '@aec/plant/piping/model';
import type { PipeRun } from '@aec/plant/types';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac, type HvacSlice } from '@aec/systems/hvac/model';
import type { CadDocument } from '@core/model/types';

export type ResolvedObject =
  | { readonly ok: true; readonly id: string }
  | { readonly ok: false; readonly code: 'S3P_OBJECT_UNKNOWN' | 'S3P_OBJECT_AMBIGUOUS'; readonly message: string };

const unknown = (reference: string): ResolvedObject => ({
  ok: false,
  code: 'S3P_OBJECT_UNKNOWN',
  message: `no object "${reference}" (not an entity, building element, plant tag or id, routed line, tie-in, inline component, containment run or duct run)`,
});

/** Canonical id of the object `reference` names; plant objects that stand for a model object resolve to that model object. */
export function resolveObject(doc: CadDocument, reference: string): ResolvedObject {
  if (reference === '' || reference in Object.prototype) return unknown(reference);
  const data = getPlantData(doc);
  const plant = objectByRef(data, reference);
  if (plant === 'ambiguous')
    return { ok: false, code: 'S3P_OBJECT_AMBIGUOUS', message: `tag "${reference}" is held by several plant objects (several scopes)` };
  if (plant !== null)
    return { ok: true, id: plant.target.kind !== 'reserved' && elementOf(doc, plant.target) !== null ? plant.target.id : plant.id };
  if (own(doc.entities, reference) !== undefined || own(getBuilding(doc).elements, reference) !== undefined)
    return { ok: true, id: reference };
  if (own(getElectrical(doc).runs, reference) !== undefined || own(getHvac(doc).runs, reference) !== undefined)
    return { ok: true, id: reference };
  const target = resolveTarget(doc, reference);
  if (target.ok) return { ok: true, id: reference };
  const holders = foreignTagHolders(doc, reference);
  if (holders.length > 1)
    return { ok: false, code: 'S3P_OBJECT_AMBIGUOUS', message: `"${reference}" names ${holders.length} model objects` };
  return holders[0] === undefined ? unknown(reference) : { ok: true, id: holders[0].element.id };
}

/** `id (TAG)` when a model object with a tag stands behind `id`, else `id`. */
export function labelOf(doc: CadDocument, id: string): string {
  const target = resolveTarget(doc, id);
  return target.ok && target.element.tag !== undefined ? `${id} (${target.element.tag})` : id;
}

/** Whether `id` still stands for something in `doc` (a status of a deleted object is dangling). */
export const objectExists = (doc: CadDocument, id: string): boolean =>
  [...watchedValues(doc, id).values()].some((value) => value !== undefined);

const CLAIMING_PROVIDERS = ['buildingElement', 'pipeLine', 'tieIn', 'inlineComponent', 'nozzle', 'pidInstrument'] as const;

interface RunIndex {
  readonly byLine: ReadonlyMap<string, readonly string[]>;
  readonly byInline: ReadonlyMap<string, readonly string[]>;
}

const runIndexes = new WeakMap<object, RunIndex>();

/** Run ids by line id and by inline component id, built once per runs record (the record identity is the cache key). */
function runIndex(runs: Readonly<Record<string, PipeRun>>, runOrder: readonly string[]): RunIndex {
  const cached = runIndexes.get(runs);
  if (cached !== undefined) return cached;
  const byLine = new Map<string, string[]>();
  const byInline = new Map<string, string[]>();
  const push = (map: Map<string, string[]>, key: string, runId: string): void => void map.set(key, [...(map.get(key) ?? []), runId]);
  for (const runId of runOrder) {
    const run = runs[runId];
    if (run === undefined) continue;
    push(byLine, run.lineId, runId);
    for (const component of run.inline ?? []) push(byInline, component.id, runId);
  }
  const built = { byLine, byInline };
  runIndexes.set(runs, built);
  return built;
}

const ductItemIndexes = new WeakMap<object, WeakMap<object, ReadonlyMap<string, readonly string[]>>>();

/** Inline component and air terminal ids by duct run id, built once per (components, terminals) record pair (the record identities are the cache key). */
function ductItemIndex(hvac: HvacSlice): ReadonlyMap<string, readonly string[]> {
  const byTerminals = ductItemIndexes.get(hvac.components) ?? new WeakMap<object, ReadonlyMap<string, readonly string[]>>();
  ductItemIndexes.set(hvac.components, byTerminals);
  const cached = byTerminals.get(hvac.terminals);
  if (cached !== undefined) return cached;
  const byRun = new Map<string, string[]>();
  for (const item of [...Object.values(hvac.components), ...Object.values(hvac.terminals)])
    byRun.set(item.runId, [...(byRun.get(item.runId) ?? []), item.id]);
  byTerminals.set(hvac.terminals, byRun);
  return byRun;
}

/**
 * The records of `doc` that make up object `id`, by slot name: its entity, building element (the equipment of a nozzle id `<element>:<mark>`), plant object,
 * the plant object claiming it, routed line, tie-in, runs of the line, run holding the inline component, P&ID item, containment run, duct run with its inline
 * components and air terminals, and the derived bodies of either run (a spec edit re-derives them under an unchanged run record). A slot is `undefined` when absent.
 * @invariant references into the document, never copies: equal references mean the record was not touched
 */
export function watchedValues(doc: CadDocument, id: string): Map<string, unknown> {
  const values = new Map<string, unknown>();
  const building = getBuilding(doc);
  const data = getPlantData(doc);
  const piping = getPiping(doc);
  values.set('entity', own(doc.entities, id));
  values.set('building', own(building.elements, id));
  const colon = id.indexOf(':');
  if (colon > 0) values.set('nozzleEquipment', own(building.elements, id.slice(0, colon)));
  values.set('plantObject', own(data.objects, id));
  const claimed = objectRegistry(data).byTarget;
  for (const provider of CLAIMING_PROVIDERS) {
    const owner = claimed.get(`${provider}:${id}`);
    if (owner !== undefined) values.set(`claimedBy:${provider}`, own(data.objects, owner));
  }
  values.set('line', own(piping.lines, id));
  values.set('tieIn', own(piping.tieIns, id));
  values.set('run', own(piping.runs, id));
  const index = runIndex(piping.runs, piping.runOrder);
  for (const runId of [...(index.byLine.get(id) ?? []), ...(index.byInline.get(id) ?? [])]) values.set(`run:${runId}`, piping.runs[runId]);
  values.set('pid', own(getPid(doc).items, id));
  const containmentRun = own(getElectrical(doc).runs, id);
  values.set('containmentRun', containmentRun);
  const hvac = getHvac(doc);
  const ductRun = own(hvac.runs, id);
  values.set('ductRun', ductRun);
  for (const bodyId of [...(containmentRun?.entityIds ?? []), ...(ductRun?.entityIds ?? [])])
    values.set(`body:${bodyId}`, own(doc.entities, bodyId));
  for (const itemId of ductItemIndex(hvac).get(id) ?? [])
    values.set(`ductItem:${itemId}`, own(hvac.components, itemId) ?? own(hvac.terminals, itemId));
  return values;
}
