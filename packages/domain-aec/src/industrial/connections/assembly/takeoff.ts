/** Takeoff lines of the steel connections (FR-S3P-48): `steelConnection.<kind>.ea | kg` and `steelConnection.bolt M<d>.ea` in `quantity_takeoff`, derived from the members now; frame connections carry no material. */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../../building/quantities/takeoffBasics';
import { derivedRows } from './rows';

/** @invariant no line without records or in a non-mm document */
export function addConnectionTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  if (doc.units !== 'mm' || doc.plant?.steelConnections === undefined) return;
  for (const { connection, derived } of derivedRows(doc)) {
    const detail = derived?.detail;
    if (detail === null || detail === undefined) continue;
    takeoff.add(
      'connection',
      connection.kind,
      `Steel connections, ${connection.kind}`,
      [
        ['ea', 'count', 1],
        ['kg', 'plate / angle mass', detail.massKg],
      ],
      'steelConnection',
    );
    takeoff.add(
      'connection',
      `bolt M${detail.boltDiameterMm}`,
      `Connection bolts M${detail.boltDiameterMm}`,
      [['ea', 'count', detail.boltCount]],
      'steelConnection',
    );
  }
}
