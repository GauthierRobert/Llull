/** `steel_connection_takeoff` (FR-S3P-48): the steel connections with their plate, angle, bolt, weld and cope quantities. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { refuseConnections } from './codes';
import { CONNECTION_KINDS, getSteelConnections, steelConnectionsOf } from './model';
import { connectionRow, connectionTotals, derivedRows } from './rows';

/**
 * @affects none; data = { connections (derived from the members now), totals: { count, byKind, bolts, weldLengthMm, massKg, copeRemovedKg } }
 * @failure non-mm -> SCN_UNITS_UNSUPPORTED; unknown connection id -> SCN_CONNECTION_UNKNOWN
 */
export const steelConnectionTakeoff = defineCommand({
  name: 'steel_connection_takeoff',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Read-only list and quantities of the steel connections made by add_assembly_connections / connect_members: per record kind (frame, shear_clip, fin_plate, gusset, splice), member, end, support, node, frame type / gap / move, cope { depthMm, lengthMm } and detail { plate / angle sizes, boltCount, boltDiameterMm, weldLengthMm, massKg, copeRemovedKg }; ' +
    'data.totals { count, byKind, bolts, weldLengthMm, massKg, copeRemovedKg }. Filters: ids, kinds, memberIds. Mm documents only.',
  params: z.object({
    ids: z.array(z.string()).describe('Only these connection ids.').optional(),
    kinds: z.array(z.enum(CONNECTION_KINDS)).describe('Only these kinds.').optional(),
    memberIds: z.array(z.string()).describe('Only connections at these members.').optional(),
  }),
  run: (doc, params): CommandResult => {
    if (doc.units !== 'mm')
      return refuseConnections(doc, 'steel_connection_takeoff', 'SCN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const all = steelConnectionsOf(getSteelConnections(doc));
    const unknown = (params.ids ?? []).filter((id) => !all.some((connection) => connection.id === id));
    if (unknown.length > 0)
      return refuseConnections(
        doc,
        'steel_connection_takeoff',
        'SCN_CONNECTION_UNKNOWN',
        `no steel connection ${unknown.join(', ')}`,
        unknown,
      );
    const wanted = all.filter(
      (connection) =>
        (params.ids === undefined || params.ids.includes(connection.id)) &&
        (params.kinds === undefined || params.kinds.includes(connection.kind)) &&
        (params.memberIds === undefined || params.memberIds.includes(connection.memberId)),
    );
    const rows = derivedRows(doc, wanted);
    const totals = connectionTotals(rows);
    return report(
      doc,
      wanted.length === 0
        ? 'Steel connections: none.'
        : `Steel connections: ${wanted.length} (${Object.entries(totals.byKind)
            .map(([kind, n]) => `${n} ${kind}`)
            .join(', ')}), ${totals.bolts} bolts, ${totals.massKg.toFixed(1)} kg.`,
      { connections: rows.map((row) => connectionRow(row)), totals },
    );
  },
});
