/** `remove_steel_connection` (FR-S3P-48): detach frame / assembly connections from their member ends. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConnections } from './codes';
import { getSteelConnections, steelConnectionsOf, withSteelConnections } from './model';

/**
 * @affects plant.steelConnections.connections (removed; their derived bodies go with them); a member end stays where it is
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; nothing given or an id that is not a connection -> SCN_CONNECTION_UNKNOWN (nothing removed)
 */
export const removeSteelConnection = defineCommand({
  name: 'remove_steel_connection',
  annotations: { destructive: true },
  description:
    'Remove steel connections made by connect_members / add_assembly_connections, by connection id (ids) and / or every connection at the given members (memberIds). A removed frame connection no longer follows its support (the member end stays where it is); ' +
    'a removed assembly connection loses its quantities and bodies. Nothing is removed unless every id is a connection. Mm documents only.',
  params: z.object({
    ids: z.array(z.string()).describe('Connection ids.').optional(),
    memberIds: z.array(z.string()).describe('Remove every connection at these members.').optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (message: string, ids: readonly string[] = []): CommandResult =>
      refuseConnections(doc, 'remove_steel_connection', 'SCN_CONNECTION_UNKNOWN', message, ids);
    if (doc.units !== 'mm')
      return refuseConnections(doc, 'remove_steel_connection', 'SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getSteelConnections(doc);
    const all = steelConnectionsOf(slice);
    const unknown = (params.ids ?? []).filter((id) => !all.some((connection) => connection.id === id));
    if (unknown.length > 0) return fail(`no steel connection ${unknown.join(', ')}`, unknown);
    const doomed = new Set(
      all
        .filter((connection) => (params.ids ?? []).includes(connection.id) || (params.memberIds ?? []).includes(connection.memberId))
        .map((connection) => connection.id),
    );
    if (doomed.size === 0) return fail('give ids or memberIds that hold a connection');
    return {
      document: withSteelConnections(doc, {
        ...slice,
        connections: Object.fromEntries(Object.entries(slice.connections).filter(([id]) => !doomed.has(id))),
        order: slice.order.filter((id) => !doomed.has(id)),
      }),
      summary: `Removed ${doomed.size} steel connection(s) (${[...doomed].join(', ')}).`,
      affected: [...doomed],
    };
  },
});
