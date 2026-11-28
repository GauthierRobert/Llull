/** list_links — read-only report of the document's external references (RV1 RV-M5). */

import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { report } from '../noop';
import { componentsOfLink } from './overrides';

/**
 * @affects []
 * @invariant read-only: returns the same document; data.links has one record per link in creation order
 */
export const listLinks = defineCommand({
  name: 'list_links',
  annotations: { readOnly: true },
  description:
    'List the linked documents (external references) of this document: id, name, source file hash / path / units, snapshot entity and triangle counts, the main component and every component of the link, ' +
    'the placing instance, overrides (visible, appearance, hidden members) and whether it is tiled. Read-only.',
  params: z.object({}),
  run: (doc): CommandResult => {
    const links = (doc.linkOrder ?? []).flatMap((id) => {
      const link = doc.links?.[id];
      if (link === undefined) return [];
      return [
        {
          id: link.id,
          name: link.name,
          source: link.source,
          componentId: link.componentId,
          componentIds: componentsOfLink(doc, link).map((component) => component.id),
          instanceId: link.instanceId,
          overrides: link.overrides,
          tiled: link.tiles !== undefined,
          tiles: link.tiles ?? null,
        },
      ];
    });
    const triangles = links.reduce((sum, link) => sum + link.source.triangles, 0);
    return report(
      doc,
      `list_links: ${links.length} link(s), ${triangles} triangles in total, ${links.filter((link) => link.tiled).length} tiled.`,
      { links },
    );
  },
});
