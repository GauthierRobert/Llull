/** Clash source of the assembly connections (FR-S3P-48, S3P-STR-04): the derived plate / angle boxes, group = connection id, connected to the two members they join. */

import type { CadDocument } from '@core/model/types';
import type { ExternalBody } from '../../clash/clashSources';
import { connectionBodies } from './bodies';
import { deriveConnection } from './derive';
import { getSteelConnections, steelConnectionsOf } from './model';
import { memberGeos } from './nodes';

export function connectionClashBodies(doc: CadDocument): readonly ExternalBody[] {
  const slice = getSteelConnections(doc);
  if (slice.order.length === 0 || doc.units !== 'mm') return [];
  const geos = memberGeos(doc);
  return steelConnectionsOf(slice).flatMap((connection) => {
    const geo = geos.get(connection.memberId);
    const derived = deriveConnection(geos, connection);
    if (geo === undefined || derived === null) return [];
    return connectionBodies(connection, geo, derived).map(
      (body): ExternalBody => ({
        id: `${connection.id}/${body.part}`,
        kind: 'solid',
        box: body.box,
        group: connection.id,
        connectedTo: [connection.memberId, connection.supportId],
      }),
    );
  });
}
