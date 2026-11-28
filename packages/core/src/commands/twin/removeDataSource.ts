/** remove_data_source (RV1 RV-M7). */

import { defineCommand, z } from '../schema';
import { refuse, twinOf } from './twinModel';

/**
 * @affects removes 1 data source; with force also its bindings (and their ids from colour maps)
 * @failure TWIN_SOURCE_UNKNOWN; bound and no force -> TWIN_IN_USE -> no-op
 */
export const removeDataSource = defineCommand({
  name: 'remove_data_source',
  description:
    'Remove a data source from the document. A source that tag bindings use is refused (TWIN_IN_USE, the binding ids are listed) unless `force` is true, which ' +
    'removes those bindings as well (and takes them out of colour maps). Stored series stay in the machine cache. Errors: TWIN_SOURCE_UNKNOWN, TWIN_IN_USE. ' +
    'Returns the removed source id and binding ids in affected.',
  annotations: { destructive: true },
  params: z.object({
    id: z.string().describe('Id of the data source (list_data_sources).'),
    force: z.boolean().optional().describe('true: also remove the tag bindings of this source. Default false.'),
  }),
  run: (doc, { id, force }) => {
    const command = 'remove_data_source';
    const twin = twinOf(doc);
    if (!Object.hasOwn(twin.sources, id))
      return refuse(doc, command, 'TWIN_SOURCE_UNKNOWN', `no data source '${id}'`, 'list_data_sources shows the ids', [id]);
    const bound = Object.values(twin.bindings)
      .filter((binding) => binding.sourceId === id)
      .map((binding) => binding.id);
    if (bound.length > 0 && force !== true)
      return refuse(
        doc,
        command,
        'TWIN_IN_USE',
        `data source '${id}' is used by binding(s) ${bound.join(', ')}`,
        'remove_tag_binding them first, or pass force true',
        [id, ...bound],
      );
    const gone = new Set(bound);
    const sources = Object.fromEntries(Object.entries(twin.sources).filter(([key]) => key !== id));
    const bindings = Object.fromEntries(Object.entries(twin.bindings).filter(([key]) => !gone.has(key)));
    const colourMaps = Object.fromEntries(
      Object.entries(twin.colourMaps).map(([key, map]) => [
        key,
        map.bindingIds === undefined ? map : { ...map, bindingIds: map.bindingIds.filter((b) => !gone.has(b)) },
      ]),
    );
    return {
      document: { ...doc, twin: { ...twin, sources, bindings, colourMaps } },
      summary: `Removed data source ${id}${bound.length === 0 ? '' : ` and ${bound.length} binding(s): ${bound.join(', ')}`}.`,
      affected: [id, ...bound],
    };
  },
});
