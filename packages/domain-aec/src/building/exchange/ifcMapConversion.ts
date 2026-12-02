/** IfcProjectedCRS + IfcMapConversion of the document's map conversion (systems 03 SVC, TR-SVC-13): `define_map_conversion`, else the site CRS (`set_site_crs`). */

import type { CadDocument } from '@core/model/types';
import { effectiveMapConversion } from '../../systems/coordinates/mapConversion';
import type { ExportWarning } from './ifcPlant';
import { ifcString, type StepWriter } from './ifcStep';

const METRES_PER_MM = 0.001;

/** STEP REAL at full precision (the usual 6-decimal ifcReal would lose the unit axis vector). */
function real(value: number): string {
  const text = String(value);
  if (text.includes('e')) return text.replace('e', 'E').replace(/^(-?\d+)E/, '$1.E');
  return text.includes('.') ? text : `${text}.`;
}

/** Writes the CRS and the conversion from `modelContext` (the project's local mm frame) to it; a site-CRS conversion with a ground scale adds the height warning to `warnings`. Returns the entities written. */
export function writeMapConversion(writer: StepWriter, doc: CadDocument, modelContext: string, warnings: ExportWarning[]): number {
  const result = writeConversion(writer, doc, modelContext);
  if (result.warning !== undefined) warnings.push(result.warning);
  return result.written;
}

function writeConversion(
  writer: StepWriter,
  doc: CadDocument,
  modelContext: string,
): { readonly written: number; readonly warning?: ExportWarning } {
  const effective = effectiveMapConversion(doc);
  if (effective === undefined) return { written: 0 };
  const { map } = effective;
  const before = writer.count;
  const unit = writer.add('IFCSIUNIT(*,.LENGTHUNIT.,$,.METRE.)');
  const name = map.epsg === undefined ? (map.crsName ?? 'Unspecified') : `EPSG:${map.epsg}`;
  const crs = writer.add(`IFCPROJECTEDCRS(${ifcString(name)},$,$,$,$,$,${unit})`);
  const values = [map.eastings, map.northings, map.height, map.xAxisAbscissa, map.xAxisOrdinate, map.scale * METRES_PER_MM].map(real);
  writer.add(`IFCMAPCONVERSION(${modelContext},${crs},${values.join(',')})`);
  const scaled = effective.source === 'site_crs' && Math.abs(map.scale - 1) > 1e-12;
  return {
    written: writer.count - before,
    ...(scaled
      ? {
          warning: {
            code: 'IFC_MAP_HEIGHT_SCALE' as const,
            id: `EPSG:${map.epsg}`,
            message: `site CRS in ground scale mode (scale ${map.scale}): IfcMapConversion scales heights by it too, so mapped heights differ from convert_coordinates by (1 - scale) x z (${Math.round((1 - map.scale) * 1e6) / 1e6} per unit of height); use scaleMode "grid" for equal heights`,
          },
        }
      : {}),
  };
}
