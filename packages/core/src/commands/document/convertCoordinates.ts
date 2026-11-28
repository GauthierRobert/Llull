/**
 * @affects nothing (read-only); affected:[]
 * @invariant geographic = [longitude, latitude, height] degrees / metres on WGS 84; "model" = document units through the site CRS frame (origin, grid rotation, scale mode)
 * @invariant heights pass through datum shifts unchanged; a 2D point is read with z = 0 and returned with 3 numbers
 * @failure unknown EPSG endpoint -> CRS_UNKNOWN; "model" without a site CRS -> CRS_NOT_SET; non-finite or out-of-range point, or a result that is not finite -> CRS_POINT_INVALID
 */

import type { CrsDefinition } from '../../lib/crs/epsgTable';
import { findCrs, inAreaOfUse } from '../../lib/crs/epsgTable';
import { conversionAccuracyM, converter, type Endpoint } from '../../lib/crs/convert';
import type { Vec3Tuple } from '../../lib/crs/geodesy';
import { makeModelFrame } from '../../lib/crs/modelFrame';
import { toMetres } from '../../model/units';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { codedRejection } from '../noop';

const MAX_POINTS = 100_000;
const ENDPOINT = /^(model|geographic|epsg:[0-9]+)$/;

const refuse = (doc: CadDocument, code: string, message: string, remediation: string): CommandResult =>
  codedRejection(doc, 'convert_coordinates', code, message, remediation);

type Resolved = { readonly endpoint: Endpoint } | { readonly refusal: CommandResult };

function resolveEndpoint(doc: CadDocument, text: string, label: string): Resolved {
  if (text === 'geographic') return { endpoint: { kind: 'geographic' } };
  if (text === 'model') {
    const siteCrs = doc.siteContext?.crs;
    const crs = siteCrs === undefined ? undefined : findCrs(siteCrs.epsg);
    if (siteCrs === undefined || crs === undefined)
      return {
        refusal: refuse(
          doc,
          'CRS_NOT_SET',
          `${label} "model" needs a site CRS`,
          'Call set_site_crs first, or convert between geographic and epsg:<n> only.',
        ),
      };
    return { endpoint: { kind: 'model', crs, frame: makeModelFrame(crs, siteCrs, toMetres(doc, 1)) } };
  }
  const code = Number(text.slice('epsg:'.length));
  const crs = findCrs(code);
  if (crs === undefined)
    return {
      refusal: refuse(
        doc,
        'CRS_UNKNOWN',
        `${label} EPSG:${code} is not in the bundled subset`,
        'Call list_crs to see the bundled EPSG codes.',
      ),
    };
  return { endpoint: { kind: 'epsg', crs } };
}

const crsOf = (endpoint: Endpoint): CrsDefinition | null => (endpoint.kind === 'geographic' ? null : endpoint.crs);

export const convertCoordinates = defineCommand({
  name: 'convert_coordinates',
  annotations: { readOnly: true },
  description:
    'Convert points between the model frame, geographic WGS 84 and any bundled EPSG CRS (list_crs), offline. `from` / `to`: "model" (document units, through the site CRS of set_site_crs: origin, grid rotation, ' +
    'and in scaleMode "ground" the point scale factor), "geographic" (WGS 84 [longitude, latitude, height] in degrees / metres) or "epsg:<code>" (projected: [easting, northing, height] metres; geographic EPSG such as 4326 / 4258: [longitude, latitude, height] degrees). ' +
    'A point is [x, y] or [x, y, z] (z = 0 when omitted); up to 100000 points per call. Heights pass through datum shifts unchanged. Returns data { from, to, count, points: [[a, b, c], ...], accuracyM, accuracyNote, outsideAreaOfUse: { from, to } }: ' +
    'projections are exact to under 1 mm; accuracyM is the worst datum-shift accuracy on the path (WGS 84 and ETRS89 are treated as equal, about 1 m; OSGB36 2 m; 0 when no datum changes). ' +
    'Refused with CRS_UNKNOWN, CRS_NOT_SET ("model" without set_site_crs) or CRS_POINT_INVALID. Does not change the document. ' +
    'Distinct from the civil tool `transform_coordinates`, which applies a calibrated local coordinate system.',
  params: z.object({
    from: z.string().regex(ENDPOINT).describe('Source frame: "model", "geographic" or "epsg:<code>" (for example "epsg:32631").'),
    to: z.string().regex(ENDPOINT).describe('Target frame: "model", "geographic" or "epsg:<code>".'),
    points: z
      .array(z.array(z.number()).min(2).max(3))
      .min(1)
      .max(MAX_POINTS)
      .describe('Points [x, y] or [x, y, z] in the source frame; at most 100000.'),
  }),
  run: (doc, params): CommandResult => {
    const from = resolveEndpoint(doc, params.from, 'from');
    if ('refusal' in from) return from.refusal;
    const to = resolveEndpoint(doc, params.to, 'to');
    if ('refusal' in to) return to.refusal;
    const fromCrs = crsOf(from.endpoint);
    const toCrs = crsOf(to.endpoint);
    const geographicSource = from.endpoint.kind === 'geographic' || fromCrs?.kind === 'geographic';
    const convert = converter(from.endpoint, to.endpoint);
    const toWgs = converter(from.endpoint, { kind: 'geographic' });
    const out: Vec3Tuple[] = [];
    let outsideFrom = 0;
    let outsideTo = 0;
    for (let index = 0; index < params.points.length; index++) {
      const raw = params.points[index] as readonly number[];
      const point: Vec3Tuple = [raw[0] as number, raw[1] as number, raw[2] ?? 0];
      const badRange = geographicSource && (Math.abs(point[0]) > 180 || Math.abs(point[1]) > 90);
      const result = badRange || !point.every(Number.isFinite) ? null : convert(point);
      if (result === null || !result.every(Number.isFinite))
        return refuse(
          doc,
          'CRS_POINT_INVALID',
          `point ${index} [${raw.join(', ')}] cannot be converted (non-finite, out of range, or far outside the projection)`,
          'Give finite points; geographic longitude within 180 and latitude within 90 degrees.',
        );
      out.push(result);
      if (fromCrs !== null || toCrs !== null) {
        const [lon, lat] = toWgs(point);
        if (fromCrs !== null && !inAreaOfUse(fromCrs, lon, lat)) outsideFrom++;
        if (toCrs !== null && !inAreaOfUse(toCrs, lon, lat)) outsideTo++;
      }
    }
    const accuracyM = conversionAccuracyM(from.endpoint, to.endpoint);
    const accuracyNote =
      `projections exact to under 1 mm; datum shift accuracy ${accuracyM} m (EPSG operation accuracy; WGS 84 and ETRS89 treated as equal)` +
      (outsideFrom + outsideTo > 0 ? `; ${outsideFrom + outsideTo} point end(s) lie outside the area of use of their CRS` : '');
    return {
      document: doc,
      affected: [],
      summary: `Converted ${out.length} point(s) ${params.from} -> ${params.to}; ${accuracyNote}.`,
      data: {
        from: params.from,
        to: params.to,
        count: out.length,
        points: out.map((p) => [...p]),
        accuracyM,
        accuracyNote,
        outsideAreaOfUse: { from: outsideFrom, to: outsideTo },
      },
    };
  },
});
