/** check_am_overhang: downskin angle bands and unsupported faces of a solid for a build direction (PHY-16 FR-PRC-11, TR-PRC-30). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { is3D } from '@core/model/types';
import { toMetres } from '@core/model/units';
import type { Vec3 } from '@core/model/vectors';
import { minOf } from '@lib/arrayExtrema';
import { len3 } from '@lib/vec3';
import { prcRemediation, refusePrc } from './codes';
import {
  bandAreas,
  DEFAULT_BANDS_DEG,
  faceStatistics,
  overhangInputProblem,
  separatePlate,
  type AngleSample,
  type OverhangFace,
  type PlateLevel,
} from './overhang';
import { surfaceSource } from './overhangSource';

const COMMAND = 'check_am_overhang';
const MAX_LISTED_BELOW = 1000;
const DEFAULT_MAX_FACES = 100;
/** Named default of the plate-contact test, document units (float noise of a flat face). */
const DEFAULT_PLATE_TOLERANCE = 1e-6;
/** Largest plate tolerance accepted: 0.1 mm, a physical size independent of the document unit (a larger one would let recess ceilings pass for plate contact). */
const MAX_PLATE_TOLERANCE_M = 1e-4;
const REVIEW_REASON =
  'Computed by llull, not approved: a geometric downskin check against the rule you gave (no thermal or scan-strategy model). A qualified person must review the support plan.';
const CONVENTION =
  'downskin angle = angle between a downward-facing surface and the build plate = angle(n, -b): 0 = horizontal ceiling, 90 = vertical wall (n.b >= 0 is not downskin)';

const round = (value: number): number => Number(value.toPrecision(12));

const faceRow = (face: OverhangFace): Record<string, unknown> => ({
  id: face.id,
  surface: face.surface,
  area: round(face.area),
  downskinArea: round(face.downskinArea),
  facets: face.facets,
  minDeg: round(face.minDeg),
  maxDeg: round(face.maxDeg),
  meanDeg: round(face.meanDeg),
});

/**
 * @affects none; data = { method, fallback, buildDirection, angleConvention, totalArea, downskinArea, bands[{ fromDeg, toDeg, area }], faces[{ id, surface, area, downskinArea, facets, minDeg,
 *   maxDeg, meanDeg }] (largest downskin area first), threshold, belowThreshold { area, faceCount, faceIds }, onPlate { area, faceIds }, findings[], status, reviewRequired }
 * @invariant kernel-optional: a kernel whose shape has only planar faces gives the exact faces (method exact, planar angles exact to 1e-6 deg), otherwise the tessellated facets grouped by
 *   normal (method mesh, `fallback` says why); the threshold comparison is made only with an explicit threshold and source, strictly below it (no default); areas in document units squared
 * @failure unknown id / not a 3D solid / zero or non-finite direction / invalid bands / plate / threshold outside (0, 90] or without a source -> PRC_OVERHANG_INPUT_INVALID (refusal, unchanged doc);
 *   no threshold -> the result plus the warning PRC_OVERHANG_THRESHOLD_UNSET
 */
export const checkAmOverhang = defineCommand({
  name: 'check_am_overhang',
  description:
    'Overhang (downskin) check of a 3D solid for an additive build direction: the area of downward-facing surfaces per angle band, per-face minimum / maximum / mean angle, ' +
    'and the faces that need support. The downskin angle is the angle between a downward-facing surface and the build plate: 0 deg = a horizontal ceiling (worst), 90 deg = a vertical ' +
    'wall (a surface with n.b >= 0 is not downskin and is not counted). buildDirection points away from the plate (any non-zero vector, normalised). With a kernel and a solid whose ' +
    'faces are all planar the faces are the exact B-rep faces (ids face:<index> or the kernel name, method exact); otherwise the tessellated facets grouped by normal (ids normal:<n>, method mesh; ' +
    'curved faces give many rows, largest first, at most maxFaces listed); source mesh forces the facets. Areas are in document length units squared. threshold { downskinDeg in (0, 90], source } ' +
    'is the machine / material rule you were given (there is NO default: it differs per machine): faces with an angle strictly below it are reported with PRC_OVERHANG_BELOW_THRESHOLD ' +
    '(status fail), with up to 1000 ids (faceCount is the full count); without it the bands are still returned with the warning PRC_OVERHANG_THRESHOLD_UNSET. Without plate, flat faces on the bottom of the part count as 0 deg ceilings and fail any threshold: give plate { height } (the plate top measured along the normalised ' +
    'buildDirection, i.e. dot(point, b), document units) and the horizontal downward faces resting there are reported separately as onPlate (never below the threshold). A face standing on ' +
    'a support is not recognised: supports stay a decision of the caller. Read-only; computed by llull, not approved. Next: change buildDirection or add supports, then run again; process_report aggregates this for an AM case.',
  annotations: { readOnly: true, idempotent: true, kernelOptional: true, readsMeshTriangles: true },
  params: z.object({
    id: z.string().describe('Id of the 3D solid entity to check (instances are read from their world triangles).'),
    buildDirection: z
      .tuple([z.number(), z.number(), z.number()])
      .describe(
        'Build direction b in document axes, pointing away from the build plate (for example [0, 0, 1]). Non-zero; it is normalised.',
      ),
    bandsDeg: z
      .array(z.number())
      .max(32)
      .optional()
      .describe(
        'Reporting band edges in degrees, strictly increasing, first 0 and last 90. Default [0, 15, 30, 45, 60, 90]. Bands are reporting only, never a pass / fail rule.',
      ),
    threshold: z
      .object({
        downskinDeg: z.number().describe('Faces with a downskin angle strictly below this need support, degrees in (0, 90].'),
        source: z.string().describe('Where the rule comes from (machine vendor manual, company standard); mandatory, never blank.'),
      })
      .optional()
      .describe('The explicit support rule. Absent: bands only, PRC_OVERHANG_THRESHOLD_UNSET.'),
    plate: z
      .object({
        height: z
          .number()
          .describe('Plate top along the normalised buildDirection, dot(point, b), document units (for a +Z build: the plate top z).'),
        tolerance: z
          .number()
          .min(0)
          .optional()
          .describe(
            'How close to that height, and to the lowest level of the part, a horizontal downward face must be to rest on the plate (default 1e-6, at most 0.1 mm expressed in document units).',
          ),
      })
      .optional()
      .describe(
        'The build plate: horizontal downward faces at this height are onPlate, not overhangs. Assumes the plate covers the part footprint. Absent: nothing is excluded.',
      ),
    source: z
      .enum(['auto', 'mesh'])
      .optional()
      .describe('auto (default): exact planar faces when a kernel and an all-planar solid allow it; mesh: always the tessellated facets.'),
    maxFaces: z
      .number()
      .int()
      .min(1)
      .max(1000)
      .optional()
      .describe('Most face rows listed, largest downskin area first (default 100). Totals and bands always cover every face.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const invalid = (message: string, path: string): CommandResult =>
      refusePrc(doc, COMMAND, 'PRC_OVERHANG_INPUT_INVALID', message, [params.id], [path]);
    const entity = Object.hasOwn(doc.entities, params.id) ? doc.entities[params.id] : undefined;
    if (entity === undefined) return invalid(`no entity '${params.id}'`, 'id');
    if (!is3D(entity)) return invalid(`'${params.id}' is a ${entity.kind}, not a 3D solid`, 'id');
    const length = len3(params.buildDirection);
    if (!Number.isFinite(length) || !(length > 0)) return invalid('buildDirection must be a finite non-zero vector', 'buildDirection');
    const build: Vec3 = [params.buildDirection[0] / length, params.buildDirection[1] / length, params.buildDirection[2] / length];
    const edges = params.bandsDeg ?? DEFAULT_BANDS_DEG;
    const rule = params.threshold;
    const problem = overhangInputProblem(edges, rule);
    if (problem !== null) return invalid(problem.message, problem.path);
    const surface = surfaceSource(doc, entity, build, ctx?.kernel, params.source === 'mesh', params.plate !== undefined);
    const levels = surface.groups.flatMap((group) => group.samples.flatMap((sample) => (sample.level === undefined ? [] : [sample.level])));
    const plateProblem =
      params.plate?.tolerance !== undefined && toMetres(doc, params.plate.tolerance) > MAX_PLATE_TOLERANCE_M
        ? `plate.tolerance ${params.plate.tolerance} is above 0.1 mm in document units`
        : null;
    if (plateProblem !== null) return invalid(plateProblem, 'plate.tolerance');
    const plate: PlateLevel | undefined =
      params.plate === undefined
        ? undefined
        : {
            height: params.plate.height,
            tolerance: params.plate.tolerance ?? DEFAULT_PLATE_TOLERANCE,
            lowest: levels.length > 0 ? minOf(levels) : Number.POSITIVE_INFINITY,
          };
    const groups = surface.groups.map((group) => ({ ...group, ...separatePlate(group.samples, plate) }));
    const samples: AngleSample[] = groups.flatMap((group) => group.samples);
    const onPlate = groups.filter((group) => group.onPlateArea > 0);
    const faces = groups.flatMap((group) => {
      const stats = faceStatistics(group.id, group.surface, group.samples, rule?.downskinDeg);
      return stats === null ? [] : [{ stats, normal: group.normal }];
    });
    faces.sort((a, b) => b.stats.downskinArea - a.stats.downskinArea || (a.stats.id < b.stats.id ? -1 : 1));
    const downskinArea = faces.reduce((sum, { stats }) => sum + stats.downskinArea, 0);
    const totalArea = samples.reduce((sum, sample) => sum + sample.area, 0);
    const below = faces.filter(({ stats }) => stats.belowThresholdArea > 0);
    const belowArea = below.reduce((sum, { stats }) => sum + stats.belowThresholdArea, 0);
    const maxFaces = params.maxFaces ?? DEFAULT_MAX_FACES;
    const findings =
      rule === undefined
        ? [
            {
              code: 'PRC_OVERHANG_THRESHOLD_UNSET',
              severity: 'warn',
              ids: [params.id],
              message: 'no threshold given: the bands are reported, no face is judged',
              remediation: prcRemediation('PRC_OVERHANG_THRESHOLD_UNSET'),
            },
          ]
        : belowArea > 0
          ? [
              {
                code: 'PRC_OVERHANG_BELOW_THRESHOLD',
                severity: 'fail',
                ids: below.slice(0, MAX_LISTED_BELOW).map(({ stats }) => stats.id),
                message: `${below.length} face(s), ${round(belowArea)} (document units^2) below ${rule.downskinDeg} deg (${rule.source}) need support`,
                value: round(belowArea),
                limit: rule.downskinDeg,
                source: rule.source,
                remediation: prcRemediation('PRC_OVERHANG_BELOW_THRESHOLD'),
              },
            ]
          : [];
    const status = rule === undefined ? 'warn' : belowArea > 0 ? 'fail' : 'pass';
    const data = {
      id: params.id,
      method: surface.method,
      fallback: surface.fallback,
      buildDirection: build,
      angleConvention: CONVENTION,
      areaUnit: 'document length units squared',
      totalArea: round(totalArea),
      downskinArea: round(downskinArea),
      bands: bandAreas(samples, edges).map((band) => ({ ...band, area: round(band.area) })),
      faces: faces.slice(0, maxFaces).map(({ stats, normal }) => ({ ...faceRow(stats), normal })),
      facesTotal: faces.length,
      facesListed: Math.min(faces.length, maxFaces),
      threshold: rule === undefined ? null : { downskinDeg: rule.downskinDeg, source: rule.source },
      onPlate: {
        area: round(onPlate.reduce((sum, group) => sum + group.onPlateArea, 0)),
        faceIds: onPlate.slice(0, MAX_LISTED_BELOW).map((group) => group.id),
      },
      belowThreshold: {
        area: round(belowArea),
        faceCount: below.length,
        faceIds: below.slice(0, MAX_LISTED_BELOW).map(({ stats }) => stats.id),
      },
      findings,
      status,
      reviewRequired: true,
      reviewReason: REVIEW_REASON,
    };
    const verdict =
      rule === undefined
        ? 'PRC_OVERHANG_THRESHOLD_UNSET (no threshold: bands only)'
        : belowArea > 0
          ? `FAIL: ${below.length} face(s), area ${round(belowArea)}, below ${rule.downskinDeg} deg`
          : `pass: no face below ${rule.downskinDeg} deg`;
    return report(
      doc,
      `${COMMAND}: '${params.id}' ${surface.method}, ${faces.length} downward-facing face row(s), downskin area ${round(downskinArea)} of ${round(totalArea)} (document units^2); ${verdict}. Not approved: review required.`,
      data,
    );
  },
});
