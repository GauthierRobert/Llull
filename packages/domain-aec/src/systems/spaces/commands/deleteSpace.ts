/** `delete_space`: remove a space; its children move up to its parent. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseSpaces } from '../codes';
import { findSpace, getSpaces, withSpaces, type Space } from '../model';

/**
 * @affects systems.spaces.spaces[spaceId] (removed), children re-parented
 * @invariant children of the deleted space take its parent (or become roots); attached spaces are spaces of their own and are untouched; ratings stay with their objects
 * @failure unknown space -> SPC_SPACE_UNKNOWN
 */
export const deleteSpace = defineCommand({
  name: 'delete_space',
  description:
    'Delete a space (id or name). Its child spaces are re-parented to its parent (or become roots); other spaces, attachments and Ex ratings are not touched. Returns data.removed { id, name } and data.reparented (child ids).',
  params: z.object({ spaceId: z.string().min(1).describe('Id or name of the space to delete.') }),
  run: (doc, { spaceId }): CommandResult => {
    const slice = getSpaces(doc);
    const space = findSpace(slice, spaceId);
    if (space === undefined) return refuseSpaces(doc, 'delete_space', 'SPC_SPACE_UNKNOWN', `no space "${spaceId}"`, [spaceId], ['spaceId']);
    const reparented: string[] = [];
    const spaces: Record<string, Space> = {};
    for (const [id, candidate] of Object.entries(slice.spaces)) {
      if (id === space.id) continue;
      if (candidate.parentId !== space.id) {
        spaces[id] = candidate;
        continue;
      }
      const { parentId: _parent, ...rest } = candidate;
      spaces[id] = space.parentId === undefined ? rest : { ...rest, parentId: space.parentId };
      reparented.push(id);
    }
    return {
      document: withSpaces(doc, { ...slice, spaces, spaceOrder: slice.spaceOrder.filter((id) => id !== space.id) }),
      summary: `Deleted space ${space.name} (${space.id})${reparented.length === 0 ? '' : `; ${reparented.length} child space(s) moved to ${space.parentId ?? 'the root'}`}.`,
      affected: [space.id, ...reparented],
      data: { removed: { id: space.id, name: space.name }, reparented },
    };
  },
});
