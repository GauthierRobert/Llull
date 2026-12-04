/**
 * Evaluation of stored object filters (S3P-CPY-04): the plant objects a filter matches in the current document, in `plant.data.objectOrder`. Read-only.
 * Compounds are evaluated once per filter (memoised sets), so a deep or wide compound costs O(filters x objects).
 * @invariant a filter whose compound structure is cyclic or deeper than MAX_FILTER_DEPTH is not evaluated (FILTER_UNSOUND); the answers of an asking filter must be exactly its asks
 */

import type { CadDocument } from '@core/model/types';
import { getPlantData, type PlantObject } from '../model';
import { argsProblem, type FilterArgs } from './asks';
import { conditionHolds, fieldValues, type FieldContext } from './conditions';
import { EMPTY_FILTER_STORE, type FilterCondition, type ObjectFilter, type ObjectFilterStore } from './model';
import { compoundProblems } from './validate';

export type Evaluation =
  | { readonly ok: true; readonly ids: string[] }
  | { readonly ok: false; readonly code: string; readonly message: string; readonly path: string };

export const getFilterStore = (doc: Pick<CadDocument, 'plant'>): ObjectFilterStore => getPlantData(doc).objectFilters ?? EMPTY_FILTER_STORE;

/** The plant objects `filterId` matches with the answers `args`, or the refusal. */
export function evaluateFilter(doc: CadDocument, filterId: string, args: FilterArgs = {}, within?: ReadonlySet<string>): Evaluation {
  const store = getFilterStore(doc);
  if (!Object.hasOwn(store.filters, filterId))
    return {
      ok: false,
      code: 'DAT_FILTER_UNKNOWN',
      message: `no object filter "${filterId}" (${store.filterOrder.join(', ') || 'none defined'})`,
      path: 'filter',
    };
  if (compoundProblems(store.filters).length > 0)
    return { ok: false, code: 'DAT_FILTER_UNSOUND', message: 'the stored filters contain a cycle or nest too deep', path: 'filter' };
  const problem = argsProblem(store, filterId, args);
  if (problem !== null) return problem;
  const data = getPlantData(doc);
  const universe = data.objectOrder.filter((id) => within === undefined || within.has(id));
  const context: FieldContext = { doc };
  const memo = new Map<string, ReadonlySet<string>>();
  const holds = (object: PlantObject, condition: FilterCondition, value: FilterCondition['value']): boolean =>
    conditionHolds(fieldValues(context, object, condition.field), condition.op, value);
  const matching = (id: string): ReadonlySet<string> => {
    const known = memo.get(id);
    if (known !== undefined) return known;
    const filter = store.filters[id] as ObjectFilter;
    let result: Set<string>;
    if (filter.kind === 'compound') {
      const members = filter.filterIds.map(matching);
      result = new Set(
        universe.filter((objectId) =>
          filter.operator === 'and'
            ? members.every((set) => set.has(objectId))
            : filter.operator === 'or'
              ? members.some((set) => set.has(objectId))
              : !(members[0] as ReadonlySet<string>).has(objectId),
        ),
      );
    } else {
      const asked = filter.kind === 'asking' ? filter.asks : [];
      result = new Set(
        universe.filter((objectId) => {
          const object = data.objects[objectId] as PlantObject;
          return (
            filter.conditions.every((condition) => holds(object, condition, condition.value)) &&
            asked.every((ask) => holds(object, ask, args[ask.param] as FilterCondition['value']))
          );
        }),
      );
    }
    memo.set(id, result);
    return result;
  };
  const found = matching(filterId);
  return { ok: true, ids: universe.filter((objectId) => found.has(objectId)) };
}
