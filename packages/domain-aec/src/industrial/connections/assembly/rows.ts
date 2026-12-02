/** Serialised steel connections and their totals (mm, kg, rounded to 1e-3). */

import { round } from '../../../shared/numeric';
import type { SteelConnection } from './model';

export function connectionRow(connection: SteelConnection): Record<string, unknown> {
  const { detail } = connection;
  return {
    id: connection.id,
    kind: connection.kind,
    memberId: connection.memberId,
    end: connection.end,
    supportId: connection.supportId,
    nodeMm: connection.nodeMm.map((value) => round(value, 3)),
    ...(connection.frameType === undefined ? {} : { frameType: connection.frameType, gapMm: connection.gapMm ?? 0 }),
    ...(connection.movedByMm === undefined ? {} : { movedByMm: connection.movedByMm.map((value) => round(value, 3)) }),
    cope: connection.cope ?? null,
    ...(detail === undefined
      ? {}
      : { detail: { ...detail, massKg: round(detail.massKg, 3), copeRemovedKg: round(detail.copeRemovedKg, 3) } }),
  };
}

export interface ConnectionTotals {
  readonly count: number;
  readonly byKind: Record<string, number>;
  readonly bolts: number;
  readonly weldLengthMm: number;
  readonly massKg: number;
  readonly copeRemovedKg: number;
}

export function connectionTotals(connections: readonly SteelConnection[]): ConnectionTotals {
  const byKind: Record<string, number> = {};
  for (const connection of connections) byKind[connection.kind] = (byKind[connection.kind] ?? 0) + 1;
  return {
    count: connections.length,
    byKind,
    bolts: connections.reduce((sum, connection) => sum + (connection.detail?.boltCount ?? 0), 0),
    weldLengthMm: round(
      connections.reduce((sum, connection) => sum + (connection.detail?.weldLengthMm ?? 0), 0),
      3,
    ),
    massKg: round(
      connections.reduce((sum, connection) => sum + (connection.detail?.massKg ?? 0), 0),
      3,
    ),
    copeRemovedKg: round(
      connections.reduce((sum, connection) => sum + (connection.detail?.copeRemovedKg ?? 0), 0),
      3,
    ),
  };
}
