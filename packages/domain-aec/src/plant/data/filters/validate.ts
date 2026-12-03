/**
 * Load-time checks of `plant.data.objectFilters` and the structural checks define_object_filter applies to the filter it would add: shape and bounds, keys equal ids,
 * references to existing filters / objects, compounds acyclic and at most MAX_FILTER_DEPTH deep (O(filters + references): memoised, so a hostile fan-out cannot blow up).
 */

import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import { MAX_FILTERS, MAX_FILTER_DEPTH, MAX_SELECT_SETS, validId, type ObjectFilter, type ObjectFilterStore } from './model';
import { argsProblem, askConflict } from './asks';
import { valueProblem } from './conditions';
import { storeSchema } from './schema';

type Filters = Readonly<Record<string, ObjectFilter>>;

/** Why the compound structure of `filters` is invalid (a cycle through `id`, a missing member, depth beyond the bound), as messages; empty when sound. */
export function compoundProblems(filters: Filters, root = 'plant.data.objectFilters.filters'): string[] {
  const depth = new Map<string, number>();
  const problems: string[] = [];
  const onPath = new Set<string>();
  const visit = (id: string): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    const filter = Object.hasOwn(filters, id) ? (filters[id] as ObjectFilter) : undefined;
    if (filter === undefined || filter.kind !== 'compound') return 1;
    if (onPath.has(id)) {
      problems.push(`${root}.${id}: filter ${id} contains itself (a cycle)`);
      return MAX_FILTER_DEPTH + 1;
    }
    onPath.add(id);
    let deepest = 0;
    for (const member of filter.filterIds) {
      if (!Object.hasOwn(filters, member)) problems.push(`${root}.${id}.filterIds: filter ${member} does not exist`);
      deepest = Math.max(deepest, visit(member));
    }
    onPath.delete(id);
    const own = deepest + 1;
    depth.set(id, own);
    if (own > MAX_FILTER_DEPTH) problems.push(`${root}.${id}: nested ${own} deep, more than ${MAX_FILTER_DEPTH}`);
    return own;
  };
  for (const id of Object.keys(filters)) visit(id);
  return [...new Set(problems)];
}

/** The checks define_object_filter and define_select_set apply, repeated on load: operator / value pairs, asks, conflicting asks of a compound, the answers of a live select set. */
function filterContentErrors(store: ObjectFilterStore, root: string): string[] {
  const errors: string[] = [];
  for (const filter of Object.values(store.filters)) {
    if (filter.kind === 'compound') continue;
    const at = `${root}.filters.${filter.id}`;
    for (const [k, condition] of filter.conditions.entries()) {
      const problem = valueProblem(condition.op, condition.value);
      if (problem !== null) errors.push(`${at}.conditions[${k}]: ${problem}`);
    }
    if (filter.kind === 'asking') {
      const params = new Set<string>();
      for (const [k, ask] of filter.asks.entries()) {
        if (params.has(ask.param)) errors.push(`${at}.asks[${k}].param: ${ask.param} is asked twice`);
        params.add(ask.param);
        if (ask.op === 'exists') errors.push(`${at}.asks[${k}].op: exists takes no answer`);
      }
    }
  }
  const conflict = askConflict(store);
  if (conflict !== null) errors.push(`${root}.filters: ${conflict}`);
  for (const set of Object.values(store.selectSets)) {
    if (set.source.kind !== 'filter' || !Object.hasOwn(store.filters, set.source.filterId)) continue;
    const problem = argsProblem(store, set.source.filterId, set.source.args);
    if (problem !== null) errors.push(`${root}.selectSets.${set.id}.source: ${problem.message}`);
  }
  return errors;
}

/** Errors of the raw `plant.data.objectFilters` (empty when absent or valid); `objectIds` are the ids of the plant objects that exist. */
export function filterStoreErrors(raw: unknown, objectIds: ReadonlySet<string>): string[] {
  if (raw === undefined) return [];
  const root = 'plant.data.objectFilters';
  if (!isRecord(raw)) return [`${root} must be an object`];
  const shape = sliceSchemaErrors(storeSchema, raw, root);
  if (shape.length > 0) return shape;
  const store = raw as unknown as ObjectFilterStore;
  const errors: string[] = [];
  if (Object.keys(store.filters).length > MAX_FILTERS) errors.push(`${root}.filters: more than ${MAX_FILTERS} filters`);
  if (Object.keys(store.selectSets).length > MAX_SELECT_SETS) errors.push(`${root}.selectSets: more than ${MAX_SELECT_SETS} select sets`);
  for (const [label, records, order] of [
    ['filters', store.filters, store.filterOrder],
    ['selectSets', store.selectSets, store.selectSetOrder],
  ] as const) {
    for (const [key, record] of Object.entries(records)) {
      if (record.id !== key) errors.push(`${root}.${label}.${key}.id must equal its key`);
      if (!order.includes(key)) errors.push(`${root}.${label}Order: ${key} is missing`);
    }
    if (new Set(order).size !== order.length || order.some((id) => !Object.hasOwn(records, id)))
      errors.push(`${root}.${label === 'filters' ? 'filterOrder' : 'selectSetOrder'}: duplicate or unknown ids`);
  }
  for (const [label, records] of [
    ['filters', store.filters],
    ['selectSets', store.selectSets],
  ] as const)
    for (const key of Object.keys(records)) if (!validId(key)) errors.push(`${root}.${label}.${key}: not a valid id`);
  appendAll(errors, compoundProblems(store.filters, `${root}.filters`));
  appendAll(errors, filterContentErrors(store, root));
  for (const filter of Object.values(store.filters)) {
    if (filter.kind !== 'compound') continue;
    if (filter.operator === 'not' ? filter.filterIds.length !== 1 : filter.filterIds.length < 2)
      errors.push(
        `${root}.filters.${filter.id}: ${filter.operator} takes ${filter.operator === 'not' ? 'exactly one' : 'at least two'} filter(s)`,
      );
  }
  for (const set of Object.values(store.selectSets)) {
    if (set.source.kind === 'filter' && !Object.hasOwn(store.filters, set.source.filterId))
      errors.push(`${root}.selectSets.${set.id}.source: filter ${set.source.filterId} does not exist`);
    if (set.source.kind === 'objects')
      for (const id of set.source.objectIds)
        if (!objectIds.has(id)) errors.push(`${root}.selectSets.${set.id}.source: plant object ${id} does not exist`);
  }
  return errors.slice(0, 50);
}
