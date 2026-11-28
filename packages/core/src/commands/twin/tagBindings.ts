/** set_tag_binding and remove_tag_binding (RV1 RV-M7): which entities a data tag drives. */

import type { CadDocument } from '../../model/types';
import type { TagBinding } from '../../model/twin';
import { entityPropertyBag } from '../../geometry/entityProperties';
import { nextId } from '../../lib/id';
import { defineCommand, z } from '../schema';
import type { ExecutionContext } from '../types';
import { isTwinId, refuse, twinOf, withTwin } from './twinModel';

const DEFAULT_PROPERTY = 'tag';

/** Entity ids whose property `key` equals `tag` (a multi-valued property matches when any value does), in document order. */
function entitiesWithProperty(doc: CadDocument, ctx: ExecutionContext | undefined, key: string, tag: string): string[] {
  const read = ctx?.properties ?? ((d: CadDocument, id: string) => entityPropertyBag(d, id, []));
  return Object.keys(doc.entities).filter((entityId) => {
    const value = read(doc, entityId)[key];
    return (Array.isArray(value) ? value : [value]).some((item) => item !== undefined && String(item) === tag);
  });
}

/**
 * @affects adds or replaces 1 tag binding (affected: [bindingId], id `bind-<step>.<k>` unless `id` is given)
 * @invariant entityIds are resolved when the command runs and stored; byProperty matching is not re-run later
 * @failure TWIN_SOURCE_UNKNOWN | TWIN_TAG_UNKNOWN | TWIN_ENTITY_UNKNOWN | TWIN_NO_MATCH | TWIN_ID_INVALID -> no-op
 */
export const setTagBinding = defineCommand({
  name: 'set_tag_binding',
  description:
    "Bind a data tag of a data source to entities: the entity's live value is raw * scale + offset. Give `entityIds` (explicit), and / or `byProperty` " +
    '(a property key, e.g. "tag"): every entity whose property of that key equals the tag name is added (property bags as in find_entities / colour rules). With neither, ' +
    'byProperty "tag" is used. The matches are resolved now and stored. An existing binding `id` is replaced. The tag must exist in the source (TWIN_TAG_UNKNOWN; a ' +
    'broker source accepts any tag). Errors: TWIN_SOURCE_UNKNOWN, TWIN_TAG_UNKNOWN, TWIN_ENTITY_UNKNOWN, TWIN_NO_MATCH (byProperty matched nothing), ' +
    'Returns the binding id in affected[0] and data { id, entityIds }. Next: colour_by_live_value.',
  params: z.object({
    sourceId: z.string().describe('Id of the data source (list_data_sources).'),
    tag: z.string().describe('Tag name inside the source (list_data_sources shows them).'),
    entityIds: z.array(z.string()).optional().describe('Entity ids driven by the tag.'),
    byProperty: z
      .string()
      .optional()
      .describe('Property key whose value must equal the tag name to add an entity (default "tag" when entityIds is not given).'),
    scale: z.number().optional().describe('Multiplier of the raw value (default 1).'),
    offset: z.number().optional().describe('Added after the multiplier (default 0).'),
    id: z.string().optional().describe('Binding id; an existing one is replaced. Default: a generated bind-<step>.<k>.'),
  }),
  run: (doc, params, ctx) => {
    const command = 'set_tag_binding';
    const twin = twinOf(doc);
    const { sourceId, tag } = params;
    const source = Object.hasOwn(twin.sources, sourceId) ? twin.sources[sourceId] : undefined;
    if (source === undefined)
      return refuse(doc, command, 'TWIN_SOURCE_UNKNOWN', `no data source '${sourceId}'`, 'bind_data_source first', [sourceId]);
    if (source.kind === 'file' && !source.tags.some((entry) => entry.tag === tag))
      return refuse(
        doc,
        command,
        'TWIN_TAG_UNKNOWN',
        `source '${sourceId}' has no tag '${tag}' (tags: ${source.tags.map((e) => e.tag).join(', ')})`,
        'list_data_sources shows the tags',
        [sourceId],
      );
    const id = params.id ?? nextId('bind');
    if (!isTwinId(id))
      return refuse(doc, command, 'TWIN_ID_INVALID', `'${id}' is not a valid id`, 'use letters, digits, _ . - (at most 64)', [id]);
    const unknown = (params.entityIds ?? []).filter((entityId) => !Object.hasOwn(doc.entities, entityId));
    if (unknown.length > 0)
      return refuse(doc, command, 'TWIN_ENTITY_UNKNOWN', `no entity ${unknown.join(', ')}`, 'list_entities shows the ids', unknown);
    const property = params.byProperty ?? (params.entityIds === undefined ? DEFAULT_PROPERTY : undefined);
    const matched = property === undefined ? [] : entitiesWithProperty(doc, ctx, property, tag);
    if (property !== undefined && matched.length === 0 && (params.entityIds ?? []).length === 0)
      return refuse(
        doc,
        command,
        'TWIN_NO_MATCH',
        `no entity has property '${property}' equal to '${tag}'`,
        'give entityIds, or set the property first (set_entity_name / tags)',
      );
    const entityIds = [...new Set([...(params.entityIds ?? []), ...matched])];
    const binding: TagBinding = {
      id,
      sourceId,
      tag,
      entityIds,
      ...(params.scale === undefined ? {} : { scale: params.scale }),
      ...(params.offset === undefined ? {} : { offset: params.offset }),
    };
    return {
      document: withTwin(doc, { ...twin, bindings: { ...twin.bindings, [id]: binding } }),
      summary: `Bound tag ${tag} of ${sourceId} to ${entityIds.length} entit${entityIds.length === 1 ? 'y' : 'ies'} (binding ${id}${params.scale === undefined && params.offset === undefined ? '' : `, value = raw * ${params.scale ?? 1} + ${params.offset ?? 0}`}): ${entityIds.slice(0, 12).join(', ')}${entityIds.length > 12 ? ', …' : ''}.`,
      affected: [id],
      data: { id, entityIds },
    };
  },
});

/**
 * @affects removes 1 tag binding (and its id from colour maps)
 * @failure TWIN_BINDING_UNKNOWN -> no-op
 */
export const removeTagBinding = defineCommand({
  name: 'remove_tag_binding',
  description:
    'Remove a tag binding (set_tag_binding) and take it out of every colour map that lists it. Error: TWIN_BINDING_UNKNOWN. Returns the binding id in affected[0].',
  annotations: { destructive: true },
  params: z.object({ id: z.string().describe('Binding id (list_data_sources lists them).') }),
  run: (doc, { id }) => {
    const twin = twinOf(doc);
    if (!Object.hasOwn(twin.bindings, id))
      return refuse(doc, 'remove_tag_binding', 'TWIN_BINDING_UNKNOWN', `no tag binding '${id}'`, 'list_data_sources shows the bindings', [
        id,
      ]);
    const bindings = Object.fromEntries(Object.entries(twin.bindings).filter(([key]) => key !== id));
    const colourMaps = Object.fromEntries(
      Object.entries(twin.colourMaps).map(([key, map]) => [
        key,
        map.bindingIds === undefined ? map : { ...map, bindingIds: map.bindingIds.filter((b) => b !== id) },
      ]),
    );
    return { document: withTwin(doc, { ...twin, bindings, colourMaps }), summary: `Removed tag binding ${id}.`, affected: [id] };
  },
});
