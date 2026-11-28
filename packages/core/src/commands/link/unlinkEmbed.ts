/** unlink_document / embed_link — end a document link by removing it or by making its snapshot ordinary (RV1 RV-M5). */

import type { CadDocument, Component, Entity } from '../../model/types';
import type { DocumentLink } from '../../model/documentLink';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed } from '../noop';
import { withoutEntities } from '../entity/entityOps';
import { refuseLink } from './refusal';
import { componentsOfLink, withoutLinkRecord } from './overrides';

const linkOf = (doc: CadDocument, id: string): DocumentLink | undefined =>
  Object.hasOwn(doc.links ?? {}, id) ? doc.links?.[id] : undefined;

/** Ids of what still places a component of `link` besides its own instance: a component outside the link, or an instance array. */
function otherUsers(doc: CadDocument, link: DocumentLink): string[] {
  const own = new Set(componentsOfLink(doc, link).map((component) => component.id));
  const arrays = Object.values(doc.instanceArrays ?? {})
    .filter((array) => own.has(array.componentId))
    .map((array) => array.id);
  const nested = Object.values(doc.components)
    .filter((component) => component.linkId !== link.id)
    .filter((component) => Object.values(component.entities).some((child) => child.kind === 'instance' && own.has(child.componentId)))
    .map((component) => component.id);
  return [...arrays, ...nested];
}

/**
 * @affects [] — the link's instances are removed (their ids are not affected entities)
 * @invariant removes the link record, every component with its linkId and every instance of those components; links / linkOrder disappear with the last link
 * @failure unknown linkId -> LINK_NOT_FOUND; an instance array or another component still places a linked component -> LINK_IN_USE
 */
export const unlinkDocument = defineCommand({
  name: 'unlink_document',
  annotations: { destructive: true },
  description:
    'Remove a linked document: the link record, its read-only components and every instance that places them. The source file is untouched. ' +
    'Use embed_link instead to keep the geometry as editable components. Refusals: LINK_NOT_FOUND, LINK_IN_USE.',
  params: z.object({ linkId: z.string().describe('Id of the link to remove (list_links).') }),
  run: (doc, { linkId }): CommandResult => {
    const link = linkOf(doc, linkId);
    if (link === undefined)
      return refuseLink(doc, 'unlink_document', 'LINK_NOT_FOUND', `no link '${linkId}'`, { ids: [linkId], path: 'linkId' });
    const users = otherUsers(doc, link);
    if (users.length > 0)
      return refuseLink(doc, 'unlink_document', 'LINK_IN_USE', `still placed by ${users.join(', ')}`, { ids: users, path: 'linkId' });
    const own = new Set(componentsOfLink(doc, link).map((component) => component.id));
    const instances = new Set(
      Object.values(doc.entities)
        .filter((e: Entity) => e.kind === 'instance' && own.has(e.componentId))
        .map((e) => e.id),
    );
    const { document: withoutInstances } = withoutEntities(doc, instances);
    const components = Object.fromEntries(Object.entries(withoutInstances.components).filter(([id]) => !own.has(id)));
    return changed(
      withoutLinkRecord({ ...withoutInstances, components }, linkId),
      `unlink_document: removed link '${link.name}' (${linkId}): ${own.size} component(s), ${instances.size} instance(s).`,
      [],
    );
  },
});

/**
 * @affects [instanceId] — the link instance, now an instance of an ordinary component
 * @invariant components and instances stay as they are, only linkId and the link record (with its tiles) go: the geometry is editable and no longer follows the file
 * @failure unknown linkId -> LINK_NOT_FOUND
 */
export const embedLink = defineCommand({
  name: 'embed_link',
  description:
    'Make a linked document editable: its components stay as ordinary components (edit_step / create_component / move members work on them), the link record, ' +
    'its tiles and its overrides are dropped, and refresh_link no longer applies. The instance keeps its placement. Refusal: LINK_NOT_FOUND.',
  params: z.object({ linkId: z.string().describe('Id of the link to embed (list_links).') }),
  run: (doc, { linkId }): CommandResult => {
    const link = linkOf(doc, linkId);
    if (link === undefined)
      return refuseLink(doc, 'embed_link', 'LINK_NOT_FOUND', `no link '${linkId}'`, { ids: [linkId], path: 'linkId' });
    const components: Record<string, Component> = { ...doc.components };
    for (const component of componentsOfLink(doc, link)) {
      const ordinary: Component = { ...component };
      delete (ordinary as { linkId?: string }).linkId;
      components[component.id] = ordinary;
    }
    return changed(
      withoutLinkRecord({ ...doc, components }, linkId),
      `embed_link: '${link.name}' (${linkId}) is now editable: ${Object.keys(components).filter((id) => doc.components[id]?.linkId === linkId).length} component(s) kept, instance ${link.instanceId}.`,
      [link.instanceId],
    );
  },
});
