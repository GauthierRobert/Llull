/**
 * @affects document `siteContext.crs` only (set / clear); `convert_coordinates` and `list_crs` read; affected:[]
 * @invariant bundled offline EPSG subset (`@lib/crs`): projections exact to < 1 mm; datum shifts carry the EPSG operation accuracy (WGS 84 = ETRS89, ~1 m)
 * @invariant grid rotation = north angle - meridian convergence at the origin; 'ground' scale = grid scale / point scale factor at the origin
 * @invariant a 2D point converts with z = 0; heights pass through datum shifts unchanged (geog2D operations)
 * @failure unknown EPSG code -> CRS_UNKNOWN; geographic CRS -> CRS_NOT_PROJECTED; origin outside the area of use -> CRS_OUT_OF_AREA; no site context / no site CRS -> CRS_NO_SITE / CRS_NOT_SET; non-finite point -> CRS_POINT_INVALID
 */

import { allCrs, findCrs, inAreaOfUse, type CrsDefinition } from '../../lib/crs/epsgTable';
import { defaultGridRotation, type SiteCrs } from '../../lib/crs/modelFrame';
import { gridFactors, wgs84ToCrs, crsToWgs84 } from '../../lib/crs/transform';
import { toMetres } from '../../model/units';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { codedRejection, noop, report } from '../noop';
import { wrapDegrees } from './siteCrsFollow';

const REMEDIATION: Readonly<Record<string, string>> = {
  CRS_UNKNOWN: 'Call list_crs to see the bundled EPSG codes (query by name or code).',
  CRS_OUT_OF_AREA: 'Pick the CRS whose area of use contains the site (list_crs shows each area), or correct the origin.',
  CRS_NOT_PROJECTED:
    'Use a projected CRS (a metric grid), e.g. the UTM zone of the site; geographic CRSs are for convert_coordinates only.',
  CRS_NO_SITE: 'Call set_site_context first: the CRS is stored on the site context.',
  CRS_NOT_SET: 'Call set_site_crs first, or convert between geographic and epsg:<n> only.',
  CRS_POINT_INVALID: 'Give every point as [x, y] or [x, y, z] finite numbers (geographic: [longitude, latitude] within range, degrees).',
};

const refuse = (
  doc: CadDocument,
  command: string,
  code: string,
  message: string,
  detail?: Readonly<Record<string, unknown>>,
): CommandResult => {
  const base = codedRejection(doc, command, code, message, REMEDIATION[code] ?? 'see the command description');
  return detail === undefined || base.error === undefined ? base : { ...base, error: { ...base.error, detail } };
};

export const setSiteCrs = defineCommand({
  name: 'set_site_crs',
  annotations: { idempotent: true },
  description:
    'Georeference the model: tie the model origin (X = Y = Z = 0) to a map coordinate reference system from the bundled offline EPSG subset (list_crs: web Mercator 3857, ' +
    'UTM WGS 84 32601-32660 / 32701-32760, ETRS89 UTM 25828-25838, Lambert-93 2154, Belgian Lambert 3812 / 31370, British National Grid 27700, RD New 28992, Swiss LV95 2056, LAEA Europe 3035, NZTM 2193, SWEREF99 TM 3006). ' +
    'Requires a site context (set_site_context): the origin defaults to the site latitude / longitude projected into the CRS, or give `origin` in the CRS (metres; degrees for a geographic CRS). ' +
    'The choice is stored (originSource "site" | "explicit", gridRotationSource "default" | "explicit"): a later set_site_context that moves the site re-projects a site-sourced origin and a default rotation, and warns when an explicit origin no longer matches the site. ' +
    '`gridRotationDeg` (counter-clockwise from the model +Y axis to GRID north) defaults to the site north angle minus the meridian convergence at the origin, so the model axes line up with true north when northAngleDeg is 0 only up to the convergence. ' +
    '`scaleMode` "grid" (default) keeps model lengths equal to grid lengths; "ground" makes model lengths ground lengths (grid = ground x point scale factor at the origin). ' +
    'Refused with CRS_UNKNOWN, CRS_NOT_PROJECTED (a geographic CRS has no metric grid), CRS_OUT_OF_AREA (origin outside the CRS area of use) or CRS_NO_SITE. Replaces a previous site CRS. `convert_coordinates` then converts "model" points. ' +
    'Differs from the civil tools `set_coordinate_system` / `transform_coordinates` (a calibrated local grid from surveyed control points); this one is an EPSG definition and does not touch them.',
  params: z.object({
    epsg: z
      .number()
      .int()
      .describe('EPSG code of a bundled CRS (see list_crs), e.g. 32631 for WGS 84 / UTM zone 31N or 2154 for Lambert-93.'),
    origin: z
      .object({
        easting: z
          .number()
          .describe('Easting of the model origin in the CRS, metres (longitude in degrees for a geographic CRS such as 4326).'),
        northing: z.number().describe('Northing of the model origin in the CRS, metres (latitude in degrees for a geographic CRS).'),
        height: z
          .number()
          .optional()
          .describe('Height of the model Z = 0 plane in metres (default: the site groundElevation converted to metres, else 0).'),
      })
      .optional()
      .describe('Model origin in the CRS. Omit to use the site latitude / longitude of the site context.'),
    gridRotationDeg: z
      .number()
      .min(-360)
      .max(360)
      .optional()
      .describe(
        'Degrees counter-clockwise (seen from +Z) from the model +Y axis to grid north. Default: site northAngleDeg minus the meridian convergence at the origin.',
      ),
    scaleMode: z
      .enum(['grid', 'ground'])
      .optional()
      .describe(
        '"grid" (default): model lengths are grid lengths. "ground": model lengths are true ground lengths; grid = ground x projection point scale factor at the origin.',
      ),
  }),
  run: (doc, params): CommandResult => {
    const name = 'set_site_crs';
    const crs = findCrs(params.epsg);
    if (crs === undefined) return refuse(doc, name, 'CRS_UNKNOWN', `EPSG:${params.epsg} is not in the bundled subset`);
    if (crs.kind === 'geographic')
      return refuse(doc, name, 'CRS_NOT_PROJECTED', `EPSG:${crs.code} ${crs.name} is geographic: the model frame needs a metric grid`);
    const site = doc.siteContext;
    if (site === undefined) return refuse(doc, name, 'CRS_NO_SITE', 'the document has no site context');
    const height = params.origin?.height ?? toMetres(doc, site.groundElevation ?? 0);
    const point =
      params.origin === undefined
        ? wgs84ToCrs(crs, [site.longitudeDeg, site.latitudeDeg, height])
        : ([params.origin.easting, params.origin.northing, height] as const);
    const [longitude, latitude] = crsToWgs84(crs, point);
    if (!Number.isFinite(longitude) || !Number.isFinite(latitude) || !inAreaOfUse(crs, longitude, latitude))
      return refuse(
        doc,
        name,
        'CRS_OUT_OF_AREA',
        `lon ${longitude.toFixed(5)}, lat ${latitude.toFixed(5)} is outside the area of use of EPSG:${crs.code} ${crs.name}`,
        { area: crs.area },
      );
    const originGrid = [point[0], point[1]] as const;
    const factors = gridFactors(crs, longitude, latitude);
    const gridRotationDeg = params.gridRotationDeg ?? wrapDegrees(defaultGridRotation(crs, originGrid, site.northAngleDeg));
    const siteCrs: SiteCrs = {
      epsg: crs.code,
      originGrid,
      originHeight: height,
      gridRotationDeg,
      scaleMode: params.scaleMode ?? 'grid',
      originSource: params.origin === undefined ? 'site' : 'explicit',
      gridRotationSource: params.gridRotationDeg === undefined ? 'default' : 'explicit',
    };
    return report(
      { ...doc, siteContext: { ...site, crs: siteCrs } },
      `Site CRS set: EPSG:${crs.code} ${crs.name}; model origin at ${originGrid[0].toFixed(3)}, ${originGrid[1].toFixed(3)} (height ${height} m); ` +
        `grid rotation ${gridRotationDeg.toFixed(6)} deg (${siteCrs.gridRotationSource}; meridian convergence ${factors.convergenceDeg.toFixed(6)} deg, point scale ${factors.scaleFactor.toFixed(8)}), scale mode ${siteCrs.scaleMode}. ` +
        `Datum shift to WGS 84: ${shiftNote(crs)}.`,
    );
  },
});

/** One-line statement of the datum shift of `crs` to WGS 84. */
function shiftNote(crs: CrsDefinition): string {
  const shift = crs.datum.shift;
  if (shift === null) return 'none (WGS 84)';
  if (shift.helmert === null) return `treated as equal to WGS 84 (EPSG operation ${shift.operationCode}, accuracy ${shift.accuracyM} m)`;
  return `Helmert EPSG operation ${shift.operationCode} (method ${shift.helmert.methodCode}), accuracy ${shift.accuracyM} m`;
}

export const clearSiteCrs = defineCommand({
  name: 'clear_site_crs',
  annotations: { idempotent: true },
  description:
    'Remove the site coordinate reference system set by `set_site_crs` (the site latitude / longitude / date-time stay). No-op when none is set.',
  params: z.object({}),
  run: (doc): CommandResult => {
    const site = doc.siteContext;
    if (site?.crs === undefined) return noop(doc, 'No site CRS to clear.');
    const { crs: _removed, ...rest } = site;
    return report({ ...doc, siteContext: rest }, `Site CRS cleared (was EPSG:${site.crs.epsg}).`);
  },
});

const SHOWN_DEFAULT = 50;

export const listCrs = defineCommand({
  name: 'list_crs',
  annotations: { readOnly: true },
  description:
    'List the bundled offline EPSG coordinate reference systems (the ones set_site_crs and convert_coordinates accept). `query` filters by a case-insensitive substring of the code, name, datum or projection method ' +
    '(e.g. "UTM zone 31", "lambert", "2056"). Returns data { total, count, crs: [{ epsg, name, kind: "geographic" | "projected", datum, method, methodCode, areaOfUse: { west, south, east, north } (degrees), ' +
    'datumShift: null | { operationCode, accuracyM, method: "equal to WGS 84" | "geocentric translations" | "position vector" | "coordinate frame" } }] }. Does not change the document.',
  params: z.object({
    query: z
      .string()
      .optional()
      .describe('Case-insensitive substring matched against code, name, datum and projection method. Omit to list everything.'),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .optional()
      .describe(`Maximum entries returned (default ${SHOWN_DEFAULT}); the summary states the total matched.`),
  }),
  run: (doc, params): CommandResult => {
    const query = params.query?.trim().toLowerCase() ?? '';
    const matches = allCrs().filter((crs) =>
      [String(crs.code), crs.name, crs.datum.name, crs.projection?.method ?? 'geographic'].some((text) =>
        text.toLowerCase().includes(query),
      ),
    );
    const shown = matches.slice(0, params.limit ?? SHOWN_DEFAULT);
    const entries = shown.map((crs) => {
      const [west, south, east, north] = crs.area;
      const shift = crs.datum.shift;
      return {
        epsg: crs.code,
        name: crs.name,
        kind: crs.kind,
        datum: crs.datum.name,
        method: crs.projection?.method ?? null,
        methodCode: crs.projection?.methodCode ?? null,
        areaOfUse: { west, south, east, north },
        datumShift:
          shift === null
            ? null
            : {
                operationCode: shift.operationCode,
                accuracyM: shift.accuracyM,
                method: shift.helmert === null ? 'equal to WGS 84' : methodName(shift.helmert.methodCode),
              },
      };
    });
    return {
      document: doc,
      affected: [],
      summary: `${matches.length} bundled CRS match${query === '' ? '' : ` "${params.query}"`}; ${entries.length} listed${entries.length < matches.length ? ' (raise limit or narrow the query)' : ''}.`,
      data: { total: matches.length, count: entries.length, crs: entries },
    };
  },
});

function methodName(code: 9603 | 9606 | 9607): string {
  return code === 9603 ? 'geocentric translations' : code === 9606 ? 'position vector' : 'coordinate frame';
}
