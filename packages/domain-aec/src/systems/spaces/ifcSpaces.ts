/**
 * IFC export of spaces (FR-S3P-45): one IfcSpace per space whose volume resolves (a box or prism extruded from its base, an attached space at its current volume), PredefinedType INTERNAL,
 * ObjectType = the space kind, aggregated in the building, with `Pset_llullSpace` (kind, hazard zone / gas group / T class). The volume is the space body; nothing is cut from other objects.
 */

import type { CadDocument } from '@core/model/types';
import {
  addPropertySet,
  extrusion,
  ifcReal,
  ifcString,
  placement,
  polygonProfile,
  rectangleProfile,
  shape,
  type Context,
} from '../../building/exchange/ifcStep';
import { getSpaces, isDustHazard, spacesOf, type Space } from './model';
import { volumeOf } from './volume';

const labelOf = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;

const hazardRows = (space: Space): string[] =>
  space.hazard === undefined
    ? []
    : [
        `IFCPROPERTYSINGLEVALUE('HazardZone',$,IFCINTEGER(${space.hazard.zone}),$)`,
        ...(isDustHazard(space.hazard)
          ? [
              labelOf('DustGroup', space.hazard.dustGroup),
              `IFCPROPERTYSINGLEVALUE('MaxSurfaceTempC',$,IFCREAL(${ifcReal(space.hazard.maxSurfaceTempC)}),$)`,
            ]
          : [labelOf('GasGroup', space.hazard.gasGroup), labelOf('TClass', space.hazard.tClass)]),
      ];

/** Writes the spaces; returns how many were written. */
export function writeSpaces(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  if (doc.units !== 'mm') return 0;
  const refs: string[] = [];
  for (const space of spacesOf(getSpaces(doc))) {
    const volume = volumeOf(doc, space);
    if (volume === null) continue;
    const height = volume.max[2] - volume.min[2];
    if (!(height > 0)) continue;
    const profile =
      volume.polygon === undefined
        ? rectangleProfile(
            context,
            [(volume.min[0] + volume.max[0]) / 2, (volume.min[1] + volume.max[1]) / 2],
            volume.max[0] - volume.min[0],
            volume.max[1] - volume.min[1],
          )
        : polygonProfile(context, volume.polygon);
    const local = placement(context, buildingPlacement, 0, 0, volume.min[2]);
    const body = shape(context, [extrusion(context, profile, height)]);
    const ref = context.writer.add(
      `IFCSPACE('${context.guid(`${space.id}:space`)}',$,${ifcString(space.name)},$,${ifcString(space.kind)},${local},${body},${ifcString(space.id)},.ELEMENT.,.INTERNAL.,$)`,
    );
    addPropertySet(context, { id: space.id, ref }, 'Pset_llullSpace', [
      labelOf('Kind', space.kind),
      `IFCPROPERTYSINGLEVALUE('HeightMm',$,IFCLENGTHMEASURE(${ifcReal(height)}),$)`,
      ...hazardRows(space),
    ]);
    refs.push(ref);
  }
  if (refs.length > 0)
    context.writer.add(`IFCRELAGGREGATES('${context.guid('rel:building-spaces')}',$,$,$,${buildingRef},(${refs.join(',')}))`);
  return refs.length;
}
