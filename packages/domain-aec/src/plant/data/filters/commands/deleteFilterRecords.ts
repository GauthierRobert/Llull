import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getPlantData, withPlantData } from '../../model';
import { refuse } from '../../commands/params';
import { getFilterStore } from '../evaluate';

/**
 * @affects plant.data.objectFilters.filters[id] (-1) as ONE step
 * @invariant a filter that a compound filter or a live select set still names is never deleted (no dangling reference)
 * @failure unknown id -> DAT_FILTER_UNKNOWN; still referenced -> DAT_FILTER_IN_USE; document unchanged
 */
export const deleteObjectFilter = defineCommand({
  name: 'delete_object_filter',
  description:
    'Delete a stored object filter by id. Refused while a compound filter or a live select set names it (DAT_FILTER_IN_USE, the message lists them): delete or replace those first. Returns data = { id }.',
  params: z.object({ id: z.string().describe('Object filter id.') }),
  run: (doc, { id }): CommandResult => {
    const store = getFilterStore(doc);
    if (!Object.hasOwn(store.filters, id))
      return refuse(doc, 'delete_object_filter', { code: 'DAT_FILTER_UNKNOWN', message: `no object filter "${id}"`, paths: ['id'] });
    const users = [
      ...Object.values(store.filters).flatMap((filter) => (filter.kind === 'compound' && filter.filterIds.includes(id) ? [filter.id] : [])),
      ...Object.values(store.selectSets).flatMap((set) => (set.source.kind === 'filter' && set.source.filterId === id ? [set.id] : [])),
    ];
    if (users.length > 0)
      return refuse(doc, 'delete_object_filter', {
        code: 'DAT_FILTER_IN_USE',
        message: `filter ${id} is used by ${users.join(', ')}`,
        paths: ['id'],
        ids: users,
      });
    const { [id]: removed, ...filters } = store.filters;
    void removed;
    return {
      document: withPlantData(doc, {
        ...getPlantData(doc),
        objectFilters: { ...store, filters, filterOrder: store.filterOrder.filter((other) => other !== id) },
      }),
      summary: `delete_object_filter: deleted filter ${id}.`,
      affected: [id],
      data: { id },
    };
  },
});

/**
 * @affects plant.data.objectFilters.selectSets[id] (-1) as ONE step
 * @failure unknown id -> DAT_SELECT_SET_UNKNOWN; document unchanged
 */
export const deleteSelectSet = defineCommand({
  name: 'delete_select_set',
  description: 'Delete a stored select set by id. Returns data = { id }.',
  params: z.object({ id: z.string().describe('Select set id.') }),
  run: (doc, { id }): CommandResult => {
    const store = getFilterStore(doc);
    if (!Object.hasOwn(store.selectSets, id))
      return refuse(doc, 'delete_select_set', { code: 'DAT_SELECT_SET_UNKNOWN', message: `no select set "${id}"`, paths: ['id'] });
    const { [id]: removed, ...selectSets } = store.selectSets;
    void removed;
    return {
      document: withPlantData(doc, {
        ...getPlantData(doc),
        objectFilters: { ...store, selectSets, selectSetOrder: store.selectSetOrder.filter((other) => other !== id) },
      }),
      summary: `delete_select_set: deleted select set ${id}.`,
      affected: [id],
      data: { id },
    };
  },
});
