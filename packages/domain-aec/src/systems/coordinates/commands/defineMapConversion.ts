/** `define_map_conversion` (TR-SVC-13, FR-SVC-17, VC-SVC-10): the IfcMapConversion of the model: local mm -> map metres. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCoordinates } from '../codes';
import { siteCrsConversion } from '../mapConversion';
import { MAP_FRAME, getCoordinates, withCoordinates, type MapConversion } from '../model';

const finite = (value: number | undefined): boolean => value === undefined || Number.isFinite(value);

/**
 * @affects systems.coordinates.map (replaces the previous conversion)
 * @invariant map = (E, N, H) + 0.001 scale (R(a, b) (x, y), z) for local x, y, z in mm and R the rotation of the unit vector (xAxisAbscissa, xAxisOrdinate) (normalised on entry); the inverse is exact to the last bit of the arithmetic (<= 1e-9 m); one conversion per document: it takes precedence over the site CRS of set_site_crs, which is used when none is defined; export_ifc writes it as IfcMapConversion + IfcProjectedCRS
 * @failure non-mm document -> CRD_UNITS_UNSUPPORTED; missing eastings / northings, zero axis vector, scale <= 0, non-finite value -> CRD_MAP_INVALID; fromSiteCrs without a (bundled) site CRS -> CRD_MAP_INVALID
 */
export const defineMapConversion = defineCommand({
  name: 'define_map_conversion',
  description:
    'Define the map conversion of the model (IFC IfcMapConversion): the local origin sits at `eastings`, `northings`, `height` (metres in the map CRS) and the local X axis points along the unit vector ' +
    '(`xAxisAbscissa`, `xAxisOrdinate`) in the map (default 1, 0; normalised here: 0.8660254, 0.5 is 30 deg); `scale` (default 1) is the extra factor over the unit change local mm -> map metres (grid / ground factor). ' +
    'map E = eastings + 0.001 scale (a x - b y), N = northings + 0.001 scale (b x + a y), H = height + 0.001 scale z. Optional `epsg` / `crsName` name the map CRS. ' +
    '`fromSiteCrs` true copies the conversion from the site CRS (set_site_crs, one map conversion for both). Read it with coordinates_in_frame frame "map" (points are world mm -> data.points[].map [E, N, H]; with toWorld, map -> world). ' +
    'This conversion takes precedence over the site CRS; without it the site CRS (if set) is the map frame. export_ifc writes it as IfcMapConversion with an IfcProjectedCRS. Mm documents only. Returns data.map.',
  params: z.object({
    eastings: z.number().describe('Eastings of the local origin in the map CRS, metres (required unless fromSiteCrs).').optional(),
    northings: z.number().describe('Northings of the local origin, metres (required unless fromSiteCrs).').optional(),
    height: z.number().describe('Orthogonal height of the local origin, metres (default 0).').optional(),
    xAxisAbscissa: z.number().describe('East component of the local X axis (default 1); normalised with xAxisOrdinate.').optional(),
    xAxisOrdinate: z.number().describe('North component of the local X axis (default 0); normalised with xAxisAbscissa.').optional(),
    scale: z.number().describe('Extra scale factor over mm -> m (default 1, > 0).').optional(),
    epsg: z.number().int().positive().describe('EPSG code of the map CRS (positive), written to the IFC.').optional(),
    crsName: z.string().describe('Name of the map CRS when no EPSG code is given.').optional(),
    fromSiteCrs: z
      .boolean()
      .describe('Copy the conversion from the site CRS (set_site_crs); other values must then be omitted.')
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    const fail = (message: string, paths: readonly string[] = []): CommandResult =>
      refuseCoordinates(doc, 'define_map_conversion', 'CRD_MAP_INVALID', message, [], paths);
    if (doc.units !== 'mm')
      return refuseCoordinates(doc, 'define_map_conversion', 'CRD_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const coordinates = getCoordinates(doc);
    let map: MapConversion;
    if (params.fromSiteCrs === true) {
      const derived = siteCrsConversion(doc);
      if (derived === undefined) return fail('fromSiteCrs needs a site CRS (set_site_crs) with a bundled EPSG code', ['fromSiteCrs']);
      map = derived;
    } else {
      const { eastings, northings } = params;
      if (eastings === undefined || northings === undefined)
        return fail('give eastings and northings (metres), or fromSiteCrs', ['eastings', 'northings']);
      const [a, b] = [params.xAxisAbscissa ?? 1, params.xAxisOrdinate ?? 0];
      const norm = Math.hypot(a, b);
      if (!(norm > 0) || ![a, b, eastings, northings, params.height].every(finite))
        return fail('the x axis vector must be finite and non-zero', ['xAxisAbscissa', 'xAxisOrdinate']);
      const scale = params.scale ?? 1;
      if (!(scale > 0) || !Number.isFinite(scale)) return fail('scale must be > 0', ['scale']);
      map = {
        eastings,
        northings,
        height: params.height ?? 0,
        xAxisAbscissa: a / norm,
        xAxisOrdinate: b / norm,
        scale,
        ...(params.epsg === undefined ? {} : { epsg: params.epsg }),
        ...(params.crsName === undefined ? {} : { crsName: params.crsName }),
      };
    }
    const siteNote = doc.siteContext?.crs === undefined ? '' : ` It takes precedence over the site CRS EPSG:${doc.siteContext.crs.epsg}.`;
    return {
      document: withCoordinates(doc, { ...coordinates, map }),
      summary: `Map conversion set${coordinates.map === undefined ? '' : ' (replaced the previous one)'}: E ${map.eastings}, N ${map.northings}, H ${map.height} m, x axis (${map.xAxisAbscissa}, ${map.xAxisOrdinate}), scale ${map.scale}${map.epsg === undefined ? '' : `, EPSG:${map.epsg}`}.${siteNote}`,
      affected: [MAP_FRAME],
      data: { map },
    };
  },
});
