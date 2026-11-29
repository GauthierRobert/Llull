import type { RegionEntity, Vec2 } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z, looseVec2, nameField, layerIdField, colorField } from '../schema';
import { codedRejection } from '../noop';
import { nextId } from '../../lib/id';
import { pointsDiagonal } from '../../lib/extent';
import { regionLoopsIssue } from '../../geometry/region';
import { faceAtPoint } from '../../geometry/planarFaces';
import { newEntity } from '../entity/newEntity';
import { withEntities } from '../entity/entityOps';
import { MAX_REGION_LOOPS, MAX_REGION_POINTS } from '../limits';
import { existingLayerOrDefault } from '../solids/shared';
import { DEFAULT_DRAW_COLOR } from './shared';
import { planeOf } from './hatchRegion';
import { planeLinework } from './faceSegments';
import {
  LOOP_ISSUES,
  angleField,
  describeRegion,
  hatchParamIssue,
  hatchProperty,
  originField,
  patternField,
  spacingField,
} from './regionHatchParams';

const COMMAND = 'hatch_at_point';

/** Default closing tolerance: a millionth of the linework extent. */
const DEFAULT_TOLERANCE_RATIO = 1e-6;

const FACE_REFUSALS = {
  TOO_LARGE: ['REGION_TOO_LARGE', 'Hatch from fewer lines (pass a smaller drawing area) or use hatch_region with ids.'],
  POINT_ON_BOUNDARY: ['REGION_POINT_ON_BOUNDARY', 'Pick a point clearly inside the area to hatch (not on a line).'],
  NOT_ENCLOSED: [
    'REGION_POINT_NOT_ENCLOSED',
    'Close the area with lines (raise tolerance to bridge small gaps) or pick a point inside a closed loop of lines.',
  ],
  TOO_COMPLEX: ['REGION_TOO_COMPLEX', 'Hatch from fewer lines (overlapping and branching linework is too tangled to resolve).'],
} as const;

/**
 * @affects creates 1 region entity at the plane origin: the smallest closed loop of linework around the point, inner separate loops as holes; sources are kept
 * @invariant linework = lines, arcs, circles, ellipses, rectangles, polylines, splines on one plane (curves tessellated, so the region has no exact
 *   `curves`); crossings and T-contacts split lines, ends and lines closer than `tolerance` join; dangling lines and bridges bound nothing; the
 *   region loops neither cross nor touch; ids are step-scoped
 * @failure bad point / spacing / angle / origin / tolerance -> REGION_BAD_PARAM; unknown plane -> REGION_ENTITY_NOT_FOUND; point not enclosed ->
 *   REGION_POINT_NOT_ENCLOSED; point on a line -> REGION_POINT_ON_BOUNDARY; more than 6000 line pieces / 256 loops / 4000 points ->
 *   REGION_TOO_LARGE; tangled linework -> REGION_TOO_COMPLEX; self-touching face -> REGION_SELF_INTERSECTING / REGION_LOOPS_TOUCH / REGION_LOOPS_CROSS
 *   -> no-op, affected:[]
 */
export const hatchAtPoint = defineCommand({
  name: 'hatch_at_point',
  description:
    'Hatch the area around a pick point bounded by LOOSE LINEWORK (AutoCAD BHATCH pick-internal-point): finds the smallest closed loop formed by all ' +
    'lines, arcs, circles, ellipses, rectangles, polylines and splines on the plane around `point = [x, y]` (plane coordinates), even where the ' +
    'lines only cross or touch each other (lines are split at every crossing / T-contact; dangling lines are ignored). Separate closed loops ' +
    'inside it become holes (islands). Creates one region (kind "region") with the chosen `pattern` (lines, cross, solid, none, ANSI31..ANSI35, ' +
    'ANSI37), `angle` (radians), `spacing` (document units) and `origin`, exactly as hatch_region; source lines stay. `plane` = sketch plane id ' +
    '(default the world XY plane at z=0). `tolerance` (document units, default a millionth of the drawing extent) joins a line end to any line or end within that distance, closing gaps ' +
    'up to that size. Curves are tessellated: the region boundary is a polygon (use hatch_region with ids for an exact circle / arc boundary). ' +
    'Refusals carry a code: REGION_POINT_NOT_ENCLOSED, REGION_POINT_ON_BOUNDARY, REGION_TOO_LARGE (over 6000 line pieces), REGION_TOO_COMPLEX, ' +
    'REGION_BAD_PARAM, REGION_ENTITY_NOT_FOUND, REGION_SELF_INTERSECTING, REGION_LOOPS_TOUCH, REGION_LOOPS_CROSS.',
  params: z.object({
    point: looseVec2('Pick point [x, y] in plane coordinates (see plane), inside the area to hatch and not on a line.'),
    plane: z
      .string()
      .describe('Sketch plane id (create_sketch_plane) whose linework is searched. Default the world XY plane at z=0.')
      .optional(),
    tolerance: z
      .number()
      .describe(
        'Closing tolerance in document units, > 0: a line end within this distance of another line (or end) joins it, and a crossing joins the cut points; unrelated points that are merely near each other are not merged. Default a millionth of the linework extent.',
      )
      .optional(),
    pattern: patternField,
    angle: angleField,
    spacing: spacingField,
    origin: originField,
    color: colorField(DEFAULT_DRAW_COLOR),
    layerId: layerIdField(),
    name: nameField(),
  }),
  run: (
    doc,
    { point, plane, tolerance, pattern = 'lines', angle, spacing, origin, color = DEFAULT_DRAW_COLOR, layerId, name },
  ): CommandResult => {
    const refuse = (code: string, message: string, remediation: string, ids: readonly string[] = []): CommandResult =>
      codedRejection(doc, COMMAND, code, message, remediation, ids);
    if (!(point.length === 2 && point.every(Number.isFinite)))
      return refuse('REGION_BAD_PARAM', 'point must be [x, y] with finite numbers', 'Give the pick point as [x, y].');
    if (tolerance !== undefined && !(tolerance > 0 && Number.isFinite(tolerance)))
      return refuse('REGION_BAD_PARAM', `tolerance must be > 0 (got ${String(tolerance)})`, 'Give a positive tolerance or omit it.');
    const paramIssue = hatchParamIssue(angle, spacing, origin);
    if (paramIssue !== null)
      return refuse('REGION_BAD_PARAM', paramIssue, 'Give positive spacing, finite angle (radians) and origin [x, y], or omit them.');
    const frame = planeOf(doc, plane);
    if (typeof frame === 'string') return refuse('REGION_ENTITY_NOT_FOUND', frame, 'Create it first (create_sketch_plane) or omit plane.');
    const linework = planeLinework(doc, frame);
    const [tooLargeCode, tooLargeFix] = FACE_REFUSALS.TOO_LARGE;
    if (linework.truncated) return refuse(tooLargeCode, 'more than 6000 line pieces on the plane', tooLargeFix);
    const extent = pointsDiagonal(linework.segments.flatMap((segment) => [segment.a, segment.b]));
    const closing = tolerance ?? Math.max(1e-9, DEFAULT_TOLERANCE_RATIO * extent);
    const found = faceAtPoint(linework.segments, point as Vec2, closing);
    if (!found.ok) {
      const [code, fix] = FACE_REFUSALS[found.code];
      return refuse(code, found.message, fix);
    }
    const loops = [found.face.outer, ...found.face.holes];
    const points = loops.reduce((sum, loop) => sum + loop.length, 0);
    if (loops.length > MAX_REGION_LOOPS || points > MAX_REGION_POINTS)
      return refuse(
        tooLargeCode,
        `the face has ${loops.length} loops / ${points} points (limits ${MAX_REGION_LOOPS} / ${MAX_REGION_POINTS})`,
        tooLargeFix,
      );
    const sources = found.face.owners.map((owner) => linework.ids[owner] as string);
    const issue = regionLoopsIssue(
      loops,
      loops.map(() => false),
    );
    if (issue !== null) {
      const [message, remediation] = LOOP_ISSUES[issue.code];
      return refuse(issue.code, message, remediation, sources);
    }
    const region = newEntity(
      'region',
      nextId('region'),
      { loops, ...hatchProperty(pattern, angle, spacing, origin, loops) },
      frame.origin,
      color,
      { rotation: frame.rotation, layerId: existingLayerOrDefault(doc, layerId), name },
    ) as RegionEntity;
    const ignored = linework.otherPlane > 0 ? `; ${linework.otherPlane} shape(s) on other planes ignored` : '';
    return {
      document: withEntities(doc, [region]),
      summary:
        `hatch_at_point: created region — ${describeRegion(region, doc.displayPrecision, `${doc.units}²`)}; ` +
        `bounded by [${sources.join(', ')}], tolerance ${closing}${ignored}`,
      affected: [region.id],
    };
  },
});
