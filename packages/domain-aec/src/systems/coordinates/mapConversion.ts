/** Map conversion maths (TR-SVC-13, IfcMapConversion): local mm <-> map metres, and the effective conversion of a document (explicit one, else its site CRS). Pure. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { findCrs } from '@lib/crs/epsgTable';
import { makeModelFrame } from '@lib/crs/modelFrame';
import { toMetres } from '@core/model/units';
import { getCoordinates, type MapConversion } from './model';

const METRES_PER_MM = 0.001;
const BASELINE_UNITS = 1e6;

/** Local point [x, y, z] mm -> map [E, N, H] metres. */
export function toMap(map: MapConversion, point: Vec3): Vec3 {
  const k = METRES_PER_MM * map.scale;
  return [
    map.eastings + k * (map.xAxisAbscissa * point[0] - map.xAxisOrdinate * point[1]),
    map.northings + k * (map.xAxisOrdinate * point[0] + map.xAxisAbscissa * point[1]),
    map.height + k * point[2],
  ];
}

/** Map [E, N, H] metres -> local point [x, y, z] mm. */
export function fromMap(map: MapConversion, point: Vec3): Vec3 {
  const k = METRES_PER_MM * map.scale;
  const [dE, dN] = [point[0] - map.eastings, point[1] - map.northings];
  return [
    (map.xAxisAbscissa * dE + map.xAxisOrdinate * dN) / k,
    (-map.xAxisOrdinate * dE + map.xAxisAbscissa * dN) / k,
    (point[2] - map.height) / k,
  ];
}

/** The conversion a site CRS (`set_site_crs`) defines, in map terms (E, N exact; IfcMapConversion scales heights by `scale` too, the site CRS frame does not: they differ by (1 - scale) z in `ground` mode); undefined without a site CRS or when its EPSG code is not bundled. */
export function siteCrsConversion(doc: CadDocument): MapConversion | undefined {
  const site = doc.siteContext?.crs;
  const crs = site === undefined ? undefined : findCrs(site.epsg);
  if (site === undefined || crs === undefined) return undefined;
  const metresPerUnit = toMetres(doc, 1);
  const frame = makeModelFrame(crs, site, metresPerUnit);
  const origin = frame.toGrid([0, 0, 0]);
  // the ground scale from a long baseline (a 1-unit step would lose digits against eastings of 5e5)
  const baseline = frame.toGrid([BASELINE_UNITS, 0, 0]);
  const scale =
    site.scaleMode === 'grid' ? 1 : Math.hypot(baseline[0] - origin[0], baseline[1] - origin[1]) / (BASELINE_UNITS * metresPerUnit);
  const theta = (site.gridRotationDeg * Math.PI) / 180;
  return {
    eastings: origin[0],
    northings: origin[1],
    height: origin[2],
    xAxisAbscissa: Math.cos(theta),
    xAxisOrdinate: -Math.sin(theta),
    scale,
    epsg: site.epsg,
  };
}

/** The map conversion in force: the explicit one (`define_map_conversion`), else the one of the site CRS. */
export function effectiveMapConversion(
  doc: CadDocument,
): { readonly map: MapConversion; readonly source: 'explicit' | 'site_crs' } | undefined {
  const explicit = getCoordinates(doc).map;
  if (explicit !== undefined) return { map: explicit, source: 'explicit' };
  const derived = siteCrsConversion(doc);
  return derived === undefined ? undefined : { map: derived, source: 'site_crs' };
}
