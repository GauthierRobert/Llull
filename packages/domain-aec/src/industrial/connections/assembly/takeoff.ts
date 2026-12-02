/** Takeoff lines of the steel connections (FR-S3P-48): `steelConnection.<kind>.ea | kg` and `steelConnection.bolt M<d>.ea` in `quantity_takeoff`; frame connections carry no material. */

import type { CadDocument } from '@core/model/types';
import type { TakeoffAccumulator } from '../../../building/quantities/takeoffBasics';
import { getSteelConnections, steelConnectionsOf } from './model';

/** @invariant no line without records or in a non-mm document */
export function addConnectionTakeoff(doc: CadDocument, takeoff: TakeoffAccumulator): void {
  if (doc.units !== 'mm') return;
  for (const connection of steelConnectionsOf(getSteelConnections(doc))) {
    const { detail } = connection;
    if (detail === undefined) continue;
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
