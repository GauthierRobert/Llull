/** Serialised steel connections (derived on read) and their totals (mm, kg, rounded to 1e-3). */

import type { CadDocument } from '@core/model/types';
import { round } from '../../../shared/numeric';
import { deriveConnection, type DerivedConnection } from './derive';
import { steelConnectionsOf, getSteelConnections, type SteelConnection } from './model';
import { memberGeos } from './nodes';

export interface DerivedRow {
  readonly connection: SteelConnection;
  readonly derived: DerivedConnection | null;
}

/** Every connection of `doc` (or of `only`) with its current derivation (null when a member is gone). */
export function derivedRows(doc: CadDocument, only?: readonly SteelConnection[]): DerivedRow[] {
  const geos = memberGeos(doc);
  return (only ?? steelConnectionsOf(getSteelConnections(doc))).map((connection) => ({
    connection,
    derived: deriveConnection(geos, connection),
  }));
}

export function connectionRow({ connection, derived }: DerivedRow, movedByMm?: readonly number[]): Record<string, unknown> {
  const detail = derived?.detail ?? null;
  return {
    id: connection.id,
    kind: connection.kind,
    memberId: connection.memberId,
    end: connection.end,
    supportId: connection.supportId,
    nodeMm: derived === null ? null : derived.nodeMm.map((value) => round(value, 3)),
    ...(connection.frameType === undefined ? {} : { frameType: connection.frameType, gapMm: connection.gapMm ?? 0 }),
    ...(movedByMm === undefined ? {} : { movedByMm: movedByMm.map((value) => round(value, 3)) }),
    cope: derived?.cope ?? null,
    ...(detail === null ? {} : { detail: { ...detail, massKg: round(detail.massKg, 3), copeRemovedKg: round(detail.copeRemovedKg, 3) } }),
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

export function connectionTotals(rows: readonly DerivedRow[]): ConnectionTotals {
  const byKind: Record<string, number> = {};
  for (const { connection } of rows) byKind[connection.kind] = (byKind[connection.kind] ?? 0) + 1;
  const sum = (pick: (row: DerivedRow) => number): number =>
    round(
      rows.reduce((total, row) => total + pick(row), 0),
      3,
    );
  return {
    count: rows.length,
    byKind,
    bolts: rows.reduce((total, row) => total + (row.derived?.detail?.boltCount ?? 0), 0),
    weldLengthMm: sum((row) => row.derived?.detail?.weldLengthMm ?? 0),
    massKg: sum((row) => row.derived?.detail?.massKg ?? 0),
    copeRemovedKg: sum((row) => row.derived?.detail?.copeRemovedKg ?? 0),
  };
}
