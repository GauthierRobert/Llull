/** `release_copy_links` (S3P-CPY-03): free linked replicas so they stop following their source. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCopy } from '../codes';
import { getCopy, withCopy } from '../model';
import { ownValues } from '../../shared/own';
import { getBuilding } from '../../../building/model';

/**
 * @affects systems.copy: removes the links of the named replicas (all when none is named); no element changes
 * @invariant a freed replica keeps its body and never follows its source again
 * @failure a name that is no replica -> CPY_LINK_UNKNOWN; no links -> no-op
 */
export const releaseCopyLinks = defineCommand({
  name: 'release_copy_links',
  description:
    'Release linked copies (copy_objects_with_relationships / mirror_objects linked: true; linkable kinds: equipment, routed runs, supports): the named replicas (equipment tag, element id, run id or support id) keep their current body and stop following their source; without replicas every link is released. ' +
    'Returns data = { released [{ replicaId, sourceId, pending }], remaining }. Refusals: CPY_LINK_UNKNOWN.',
  params: z.object({ replicas: z.array(z.string().min(1)).max(5000).optional().describe('Replica tags or element ids; omit for all.') }),
  run: (doc, params): CommandResult => {
    const slice = getCopy(doc);
    const links = ownValues(slice.links, slice.linkOrder);
    const building = getBuilding(doc);
    const chosen = new Set<string>();
    for (const [index, name] of (params.replicas ?? []).entries()) {
      const link = links.find((candidate) => candidate.replicaId === name || building.elements[candidate.replicaId]?.mark === name);
      if (link === undefined)
        return refuseCopy(
          doc,
          'release_copy_links',
          'CPY_LINK_UNKNOWN',
          `"${name}" is not a linked replica`,
          [name],
          [`replicas[${index}]`],
        );
      chosen.add(link.id);
    }
    const released = links.filter((link) => params.replicas === undefined || chosen.has(link.id));
    if (released.length === 0)
      return {
        document: doc,
        summary: 'release_copy_links: there are no linked copies; no-op.',
        affected: [],
        data: { released: [], remaining: 0 },
      };
    const gone = new Set(released.map((link) => link.id));
    const links2 = Object.fromEntries(Object.entries(slice.links).filter(([id]) => !gone.has(id)));
    return {
      document: withCopy(doc, { ...slice, links: links2, linkOrder: slice.linkOrder.filter((id) => !gone.has(id)) }),
      summary: `release_copy_links: released ${released.length} link(s) (${released
        .slice(0, 4)
        .map((link) => link.replicaId)
        .join(', ')}${released.length > 4 ? ', ...' : ''}).`,
      affected: released.map((link) => link.replicaId),
      data: {
        released: released.map((link) => ({ replicaId: link.replicaId, sourceId: link.sourceId, pending: link.pending === true })),
        remaining: slice.linkOrder.length - released.length,
      },
    };
  },
});
