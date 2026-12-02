/**
 * IFC4 plates of the assembly connections (FR-S3P-48, S3P-STR-04 / §7.1): one IfcPlate (PredefinedType USERDEFINED, ObjectType = the part) per plate / angle box, extruded along its length
 * axis, with Pset_llullSteelConnection (kind, members, bolts, weld length), contained in the building. Bolts are counted in the Pset, not modelled.
 * @invariant pure; same document -> same entities in connection order
 */

import type { CadDocument } from '@core/model/types';
import {
  addPropertySet,
  extrusion,
  framePlacement,
  ifcReal,
  ifcString,
  rectangleProfile,
  shape,
  type Context,
} from '../../../building/exchange/ifcStep';
import { scale3, sub3 } from '@lib/vec3';
import { connectionBodies } from './bodies';
import { deriveConnection } from './derive';
import { getSteelConnections, steelConnectionsOf } from './model';
import { memberGeos } from './nodes';

/** Writes the plates; returns how many IfcPlate entities were written. */
export function writeConnectionPlates(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  const slice = getSteelConnections(doc);
  if (slice.order.length === 0 || doc.units !== 'mm') return 0;
  const { writer } = context;
  const geos = memberGeos(doc);
  const plates: string[] = [];
  for (const connection of steelConnectionsOf(slice)) {
    const geo = geos.get(connection.memberId);
    const derived = deriveConnection(geos, connection);
    if (geo === undefined || derived === null) continue;
    connectionBodies(connection, geo, derived).forEach((body, index) => {
      const { box } = body;
      const origin = sub3(box.center, scale3(box.axes[2], box.half[2]));
      const profile = rectangleProfile(context, [0, 0], context.mm(2 * box.half[0]), context.mm(2 * box.half[1]));
      const local = framePlacement(
        context,
        buildingPlacement,
        [context.mm(origin[0]), context.mm(origin[1]), context.mm(origin[2])],
        box.axes[2],
        box.axes[0],
      );
      const solid = shape(context, [extrusion(context, profile, context.mm(2 * box.half[2]))]);
      const ref = writer.add(
        `IFCPLATE('${context.guid(`${connection.id}:${index}`)}',$,${ifcString(`${connection.kind} ${body.part}`)},$,${ifcString(body.part)},${local},${solid},${ifcString(connection.id)},.USERDEFINED.)`,
      );
      addPropertySet(context, { id: `${connection.id}:${index}`, ref }, 'Pset_llullSteelConnection', [
        `IFCPROPERTYSINGLEVALUE('Kind',$,IFCLABEL(${ifcString(connection.kind)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Member',$,IFCLABEL(${ifcString(connection.memberId)}),$)`,
        `IFCPROPERTYSINGLEVALUE('Support',$,IFCLABEL(${ifcString(connection.supportId)}),$)`,
        `IFCPROPERTYSINGLEVALUE('BoltCount',$,IFCINTEGER(${derived.detail?.boltCount ?? 0}),$)`,
        `IFCPROPERTYSINGLEVALUE('BoltDiameterMm',$,IFCLENGTHMEASURE(${ifcReal(derived.detail?.boltDiameterMm ?? 0)}),$)`,
        `IFCPROPERTYSINGLEVALUE('WeldLengthMm',$,IFCLENGTHMEASURE(${ifcReal(derived.detail?.weldLengthMm ?? 0)}),$)`,
      ]);
      plates.push(ref);
    });
  }
  if (plates.length > 0)
    writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:connection-plates')}',$,$,$,(${plates.join(',')}),${buildingRef})`,
    );
  return plates.length;
}
