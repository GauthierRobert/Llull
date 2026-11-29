/** Named layer filters (EN11): property filters (name glob / colour / visible / locked) and group filters (explicit layer ids). */

import type { CadDocument, Layer } from '../../model/types';
import { type LayerFilter, layerMatchesFilter } from '../../model/layerStyle';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { nextId } from '../../lib/id';
import { isHexColor } from '../../lib/isHexColor';
import { changed, noop } from '../noop';

const MAX_PATTERN_LENGTH = 200;

const matching = (doc: CadDocument, filter: LayerFilter): Layer[] =>
  doc.layerOrder.flatMap((id) => {
    const layer = Object.hasOwn(doc.layers, id) ? doc.layers[id] : undefined;
    return layer !== undefined && layerMatchesFilter(layer, filter) ? [layer] : [];
  });

/**
 * @affects creates 1 filter in `layerFilters`; affected = [] (a filter is not an entity); data = { filterId, layerIds }
 * @invariant a property filter needs at least one criterion; a group filter lists existing layers; filters never change layers or entities
 * @failure empty / duplicate name, no criterion, non-#rrggbb color, pattern too long, unknown or no layer ids, kind and fields disagree -> no-op
 */
export const createLayerFilter = defineCommand({
  name: 'create_layer_filter',
  description:
    'Create a named layer filter that narrows the Layers panel list. kind "property": every given criterion must match — namePattern (glob: * any run, ? one ' +
    'character, case-insensitive), color (the layer tint #rrggbb), visible, locked. kind "group": the explicit layerIds. A filter never changes a layer; ' +
    'data.layerIds lists the layers it matches now. Deleting a layer removes it from group filters.',
  params: z.object({
    name: z.string().describe('Unique display name, e.g. "Structure" or "Locked".'),
    kind: z.enum(['property', 'group']).describe('"property" matches by layer attributes; "group" lists layer ids explicitly.'),
    namePattern: z
      .string()
      .describe(`Property filter: layer-name glob such as "A-*" (at most ${MAX_PATTERN_LENGTH} characters).`)
      .optional(),
    color: z.string().describe('Property filter: layer tint #rrggbb to match exactly.').optional(),
    visible: z.boolean().describe('Property filter: match layers whose visible flag equals this.').optional(),
    locked: z.boolean().describe('Property filter: match layers whose locked flag equals this.').optional(),
    layerIds: z.array(z.string()).describe('Group filter: ids of existing layers (at least one).').optional(),
  }),
  run: (doc, { name, kind, namePattern, color, visible, locked, layerIds }): CommandResult => {
    const trimmed = name.trim();
    if (trimmed === '') return noop(doc, 'create_layer_filter: name must not be empty; no filter created.');
    if (Object.values(doc.layerFilters ?? {}).some((filter) => filter.name === trimmed))
      return noop(doc, `create_layer_filter: a filter named "${trimmed}" already exists; no filter created.`);
    const id = nextId('layer-filter');
    let filter: LayerFilter;
    if (kind === 'group') {
      const ids = [...new Set(layerIds ?? [])];
      if (ids.length === 0 || namePattern !== undefined || color !== undefined || visible !== undefined || locked !== undefined)
        return noop(doc, 'create_layer_filter: a group filter takes layerIds (at least one) and no property criteria; no filter created.');
      const unknown = ids.filter((layerId) => !Object.hasOwn(doc.layers, layerId));
      if (unknown.length > 0) return noop(doc, `create_layer_filter: unknown layer id(s) ${unknown.join(', ')}; no filter created.`);
      filter = { id, name: trimmed, kind: 'group', layerIds: ids };
    } else {
      if (layerIds !== undefined) return noop(doc, 'create_layer_filter: layerIds belongs to a group filter; no filter created.');
      if (namePattern === undefined && color === undefined && visible === undefined && locked === undefined)
        return noop(doc, 'create_layer_filter: a property filter needs namePattern, color, visible or locked; no filter created.');
      if (namePattern !== undefined && (namePattern === '' || namePattern.length > MAX_PATTERN_LENGTH))
        return noop(doc, `create_layer_filter: namePattern must be 1..${MAX_PATTERN_LENGTH} characters; no filter created.`);
      if (color !== undefined && !isHexColor(color))
        return noop(doc, `create_layer_filter: color must be #rrggbb (got "${color}"); no filter created.`);
      filter = {
        id,
        name: trimmed,
        kind: 'property',
        ...(namePattern === undefined ? {} : { namePattern }),
        ...(color === undefined ? {} : { color }),
        ...(visible === undefined ? {} : { visible }),
        ...(locked === undefined ? {} : { locked }),
      };
    }
    const hits = matching(doc, filter).map((layer) => layer.id);
    return {
      ...changed(
        { ...doc, layerFilters: { ...doc.layerFilters, [id]: filter } },
        `Created ${kind} layer filter ${id} ("${trimmed}"): matches ${hits.length} of ${doc.layerOrder.length} layer(s)${hits.length > 0 ? ` (${hits.join(', ')})` : ''}.`,
        [],
      ),
      data: { filterId: id, layerIds: hits },
    };
  },
});

/**
 * @affects removes 1 filter from `layerFilters` (the slice goes away with its last filter); affected = []
 * @failure unknown id -> no-op
 */
export const deleteLayerFilter = defineCommand({
  name: 'delete_layer_filter',
  annotations: { destructive: true },
  description: 'Delete a layer filter by id (from create_layer_filter). Layers are not touched. Graceful no-op if the id does not exist.',
  params: z.object({ id: z.string().describe('Id of the filter to delete.') }),
  run: (doc, { id }): CommandResult => {
    const filter = doc.layerFilters !== undefined && Object.hasOwn(doc.layerFilters, id) ? doc.layerFilters[id] : undefined;
    if (filter === undefined) return noop(doc, `No layer filter ${id} — delete_layer_filter is a no-op.`);
    const { layerFilters: _all, ...rest } = doc;
    const left = Object.fromEntries(Object.entries(doc.layerFilters ?? {}).filter(([key]) => key !== id));
    return changed(
      Object.keys(left).length === 0 ? rest : { ...doc, layerFilters: left },
      `Deleted layer filter ${id} ("${filter.name}").`,
      [],
    );
  },
});
