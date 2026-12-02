/** IfcProjectedCRS + IfcMapConversion of the document's map conversion (systems 03 SVC, TR-SVC-13): `define_map_conversion`, else the site CRS (`set_site_crs`). */

import type { CadDocument } from '@core/model/types';
import { effectiveMapConversion } from '../../systems/coordinates/mapConversion';
import { ifcString, type StepWriter } from './ifcStep';

const METRES_PER_MM = 0.001;

/** STEP REAL at full precision (the usual 6-decimal ifcReal would lose the unit axis vector). */
function real(value: number): string {
  const text = String(value);
  if (text.includes('e')) return text.replace('e', 'E').replace(/^(-?\d+)E/, '$1.E');
  return text.includes('.') ? text : `${text}.`;
}

/** Writes the CRS and the conversion from `modelContext` (the project's local mm frame) to it; returns the entity count written (0 without a map conversion). */
export function writeMapConversion(writer: StepWriter, doc: CadDocument, modelContext: string): number {
  const effective = effectiveMapConversion(doc);
  if (effective === undefined) return 0;
  const { map } = effective;
  const before = writer.count;
  const unit = writer.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const name = map.epsg === undefined ? (map.crsName ?? 'Unspecified') : `EPSG:${map.epsg}`;
  const crs = writer.add(`IFCPROJECTEDCRS(${ifcString(name)},$,$,$,$,$,${unit})`);
  const values = [map.eastings, map.northings, map.height, map.xAxisAbscissa, map.xAxisOrdinate, map.scale * METRES_PER_MM].map(real);
  writer.add(`IFCMAPCONVERSION(${modelContext},${crs},${values.join(',')})`);
  return writer.count - before;
}
