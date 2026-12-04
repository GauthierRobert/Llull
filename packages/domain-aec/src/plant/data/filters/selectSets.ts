/** Select sets (S3P-CPY-04): the plant objects a stored select set holds in the current document. A fixed set drops objects that no longer exist; a filter set is evaluated at every read. */

import type { CadDocument } from '@core/model/types';
import { getPlantData } from '../model';
import { evaluateFilter, getFilterStore, type Evaluation } from './evaluate';
import type { ObjectFilterStore, SelectSet } from './model';

/** The ids in `set`, in `plant.data.objectOrder`, or the refusal of its filter. */
export function selectSetMembers(doc: CadDocument, set: SelectSet): Evaluation {
  if (set.source.kind === 'filter') return evaluateFilter(doc, set.source.filterId, set.source.args);
  const wanted = new Set(set.source.objectIds);
  return { ok: true, ids: getPlantData(doc).objectOrder.filter((id) => wanted.has(id)) };
}

export const selectSetOf = (doc: CadDocument, id: string): SelectSet | undefined => {
  const store = getFilterStore(doc);
  return Object.hasOwn(store.selectSets, id) ? store.selectSets[id] : undefined;
};

/** `store` with the fixed select sets cleared of the removed plant objects (a set object may not dangle). */
export function withoutMembers(store: ObjectFilterStore, removed: ReadonlyMap<string, unknown>): ObjectFilterStore {
  return {
    ...store,
    selectSets: Object.fromEntries(
      Object.entries(store.selectSets).map(([id, set]) => [
        id,
        set.source.kind === 'objects'
          ? { ...set, source: { kind: 'objects' as const, objectIds: set.source.objectIds.filter((member) => !removed.has(member)) } }
          : set,
      ]),
    ),
  };
}
