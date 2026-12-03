/**
 * IFC export of cable markers (FR-S3P-45, S3P-ELE-08): one IfcAnnotation (ObjectType CABLEMARKER) per derived marker, placed at its point on the stored route, named by its current tag, with `Pset_llullCableMarker`
 * (cable, kind, distance along the route). Markers have no body; the annotation is the point a drawing or a model viewer labels.
 */

import type { CadDocument } from '@core/model/types';
import { addPropertySet, ifcReal, ifcString, placement, type Context } from '../../../building/exchange/ifcStep';
import { markerTag } from '../markers/deriveMarkers';
import { getElectrical } from '../model';

const labelOf = (name: string, value: string): string => `IFCPROPERTYSINGLEVALUE('${name}',$,IFCLABEL(${ifcString(value)}),$)`;

/** Writes the markers; returns how many products were written. */
export function writeCableMarkers(context: Context, doc: CadDocument, buildingPlacement: string, buildingRef: string): number {
  if (doc.units !== 'mm') return 0;
  const electrical = getElectrical(doc);
  const refs: string[] = [];
  for (const id of electrical.markerOrder ?? []) {
    const marker = electrical.markers?.[id];
    const cable = marker === undefined ? undefined : electrical.cables[marker.cableId];
    if (marker === undefined || cable === undefined) continue;
    const local = placement(context, buildingPlacement, marker.point[0], marker.point[1], marker.point[2]);
    const ref = context.writer.add(
      `IFCANNOTATION('${context.guid(`${id}:marker`)}',$,${ifcString(markerTag(cable.tag, marker))},$,${ifcString('CABLEMARKER')},${local},$)`,
    );
    addPropertySet(context, { id, ref }, 'Pset_llullCableMarker', [
      labelOf('Cable', cable.tag),
      labelOf('Kind', marker.kind),
      `IFCPROPERTYSINGLEVALUE('DistanceMm',$,IFCLENGTHMEASURE(${ifcReal(marker.distanceMm)}),$)`,
    ]);
    refs.push(ref);
  }
  if (refs.length > 0)
    context.writer.add(
      `IFCRELCONTAINEDINSPATIALSTRUCTURE('${context.guid('rel:contains:cable-markers')}',$,$,$,(${refs.join(',')}),${buildingRef})`,
    );
  return refs.length;
}
