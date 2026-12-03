/** Walls: straight, parametric, joined at corners, hosting doors and windows. */

import type { CadDocument, Vec2 } from '@core/model/types';
import type { BuildingModel, OpeningElement, WallElement } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, z, vec2 } from '@core/commands/schema';
import { fromMm } from '@core/model/units';
import { getBuilding, isVec2List, nextElementId, nextMark, resolveLevel, toVec2, withElement } from '../model';
import { distance } from '@lib/polygon';
import { findTwin, sameSegment } from '../../shared/duplicates';
import { noop } from '@core/commands/noop';
import { commitBuilding } from '../evaluate/evaluateElements';
import { builtExtent, openingsOf, wallFrame } from '../geometry/wallGeometry';
import type { WallExtent } from '../geometry/wallExtent';
import {
  JUSTIFICATION_TEXT,
  VERTICAL_REFERENCE_TEXT,
  centrelineShift,
  justificationSchema,
  offsetChain,
  resolveTilt,
  baseFor,
  verticalReferenceSchema,
  WALL_TILT_MAX_DEG,
} from './wallPlacement';
import { wallAfterUpdate } from './wallUpdate';

/**
 * Why `opening` does not fit in `wall` (alongside `others`), or null when it fits.
 * @invariant opening lies within [0, length] along the wall, below the wall top, overlapping no other opening
 */
export function openingFitError(
  wall: Pick<WallElement, 'start' | 'end' | 'height' | 'mark'>,
  opening: Pick<OpeningElement, 'id' | 'offset' | 'width' | 'height' | 'sillHeight' | 'mark'>,
  others: ReadonlyArray<OpeningElement>,
  extent: WallExtent = { start: 0, end: wallFrame(wall).length },
): string | null {
  const left = opening.offset - opening.width / 2;
  const right = opening.offset + opening.width / 2;
  const tolerance = 1e-9;
  if (left < extent.start - tolerance || right > extent.end + tolerance)
    return `${opening.mark} spans ${left.toFixed(3)}…${right.toFixed(3)} but wall ${wall.mark} is built from ${extent.start.toFixed(3)} to ${extent.end.toFixed(3)} along its axis`;
  if (opening.sillHeight + opening.height > wall.height + tolerance)
    return `${opening.mark} top (${opening.sillHeight + opening.height}) exceeds wall ${wall.mark} height ${wall.height}`;
  for (const other of others) {
    if (other.id === opening.id) continue;
    const otherLeft = other.offset - other.width / 2;
    const otherRight = other.offset + other.width / 2;
    if (left < otherRight - tolerance && otherLeft < right - tolerance)
      return `${opening.mark} overlaps ${other.mark} in wall ${wall.mark}`;
  }
  return null;
}

const TILT_TEXT = `Inclined sketch plane: the wall plane contains the base line (the path) and leans this many degrees from the vertical (within ±${WALL_TILT_MAX_DEG}), positive toward the LEFT of the path; height is then measured along the plane and the thickness normal to it. A tilted wall has no justification, hosts no doors or windows and takes square-cut ends.`;
const NORMAL_TEXT =
  'Alternative to tiltDegrees: the normal [x, y, z] of the sketch plane through the wall path (must be perpendicular to the path); the wall is extruded normal to that plane.';

const WALL_OPTION_SHAPE = {
  thickness: z.number().optional().describe('Wall thickness (document units, > 0). Default 200 mm.'),
  height: z.number().optional().describe('Wall height above its base (document units, > 0). Default: the level height.'),
  levelId: z.string().optional().describe('Level to place the wall on. Default: active level (a "Level 0" is created if none).'),
  baseOffset: z
    .number()
    .optional()
    .describe(
      'Elevation above the level elevation of the placement reference, document units: the wall bottom unless verticalReference is middle / top. Default 0.',
    ),
  material: z
    .string()
    .optional()
    .describe('Material name used by quantities/cost: concrete (default), masonry, brick, block, timber, steel, gypsum…'),
  justification: justificationSchema.optional().describe(JUSTIFICATION_TEXT),
  verticalReference: verticalReferenceSchema.optional().describe(VERTICAL_REFERENCE_TEXT),
  tiltDegrees: z.number().optional().describe(TILT_TEXT),
  planeNormal: z.array(z.number()).length(3).optional().describe(NORMAL_TEXT),
};

type WallOptions = z.output<z.ZodObject<typeof WALL_OPTION_SHAPE>>;

type WallBuild =
  | {
      readonly ok: true;
      readonly building: BuildingModel;
      readonly wallIds: string[];
      /** Ids of the existing walls that segments were skipped as duplicates of. */
      readonly skippedAs: string[];
    }
  | { readonly ok: false; readonly reason: string };

const segmentLabel = ([start, end]: readonly [Vec2, Vec2]): string => `[${start.join(', ')}]→[${end.join(', ')}]`;

function buildWalls(
  doc: CadDocument,
  segments: ReadonlyArray<readonly [Vec2, Vec2]>,
  options: WallOptions,
  tilt: number | undefined,
): WallBuild {
  const thickness = options.thickness ?? fromMm(doc, 200);
  const reference = options.verticalReference === 'bottom' ? undefined : options.verticalReference;
  if (thickness <= 0) return { ok: false, reason: `thickness must be > 0 (got ${String(options.thickness)})` };
  const resolution = resolveLevel(doc, getBuilding(doc), options.levelId);
  if (!resolution.ok) return { ok: false, reason: resolution.reason };
  const height = options.height ?? resolution.level.height;
  const baseOffset = baseFor(options.baseOffset ?? 0, reference, height, tilt);
  if (height <= 0) return { ok: false, reason: `height must be > 0 (got ${String(options.height)})` };
  let building = resolution.building;
  const wallIds: string[] = [];
  const skippedAs: string[] = [];
  for (const [start, end] of segments) {
    if (distance(start, end) <= 0) return { ok: false, reason: `segment ${segmentLabel([start, end])} has zero length` };
    const twin = findTwin(
      building,
      'wall',
      resolution.level.id,
      (element) => element.baseOffset === baseOffset && sameSegment(element.start, element.end, start, end),
    );
    if (twin) {
      skippedAs.push(twin.id);
      continue;
    }
    const wall: WallElement = {
      id: nextElementId(building, 'wall'),
      category: 'wall',
      mark: nextMark(building, 'wall'),
      entityIds: [],
      levelId: resolution.level.id,
      start: toVec2(start),
      end: toVec2(end),
      thickness,
      height,
      baseOffset,
      material: options.material?.trim() || 'concrete',
      ...(options.justification === 'left' || options.justification === 'right' ? { justification: options.justification } : {}),
      ...(reference === undefined ? {} : { verticalReference: reference }),
      ...(tilt === undefined || tilt === 0 ? {} : { tilt }),
    };
    building = withElement(building, wall);
    wallIds.push(wall.id);
  }
  if (wallIds.length === 0) {
    return {
      ok: false,
      reason: `every segment duplicates an existing wall on ${resolution.level.id} (${skippedAs.join(', ')}); use update_wall to change them`,
    };
  }
  return { ok: true, building, wallIds, skippedAs };
}

function skippedSuffix(skippedAs: readonly string[]): string {
  if (skippedAs.length === 0) return '';
  const noun = skippedAs.length === 1 ? 'segment' : 'segments';
  return ` Skipped ${skippedAs.length} ${noun} already built as ${skippedAs.join(', ')}.`;
}

function wallResult(doc: CadDocument, build: Extract<WallBuild, { ok: true }>): CommandResult {
  const summarize = (document: CadDocument): string => {
    const walls = build.wallIds
      .map((id) => document.building?.elements[id])
      .filter((element): element is WallElement => element?.category === 'wall');
    const totalLength = walls.reduce((sum, wall) => sum + distance(wall.start, wall.end), 0);
    const first = walls[0];
    const level = first ? document.building?.levels[first.levelId] : undefined;
    return (
      `Added ${walls.length} wall(s) ${walls.map((wall) => `${wall.mark} (${wall.id})`).join(', ')} ` +
      `on ${level?.name ?? 'level'}: total length ${totalLength.toFixed(3)} ${doc.units}, ` +
      `thickness ${first?.thickness ?? 0}, height ${first?.height ?? 0}, ${first?.material ?? ''}${first?.justification === undefined ? '' : `, path on the ${first.justification} face`}.` +
      skippedSuffix(build.skippedAs)
    );
  };
  return commitBuilding(
    doc,
    build.building,
    build.wallIds,
    summarize,
    build.skippedAs.length === 0 ? { wallIds: build.wallIds } : { wallIds: build.wallIds, skippedDuplicatesOf: build.skippedAs },
  );
}

const MAX_WALL_POINTS = 500;

const justified = (value: 'left' | 'center' | 'right' | undefined): 'left' | 'right' | undefined =>
  value === 'center' ? undefined : value;

/**
 * @affects creates (points.length - 1) walls, +1 when closed, minus segments duplicating a wall (skipped)
 * @failure < 2 points / zero-length segment / every segment a duplicate -> no-op
 */
export const drawWalls = defineCommand({
  name: 'draw_walls',
  description:
    'Draw a chain of joined walls through plan points ([[x, y], …]); closed: true adds the closing wall (e.g. a building perimeter); two ' +
    'points make one straight wall. Walls meeting at endpoints (L/T/X corners) are joined automatically; doors and windows are then ' +
    'hosted with add_door / add_window. A segment that duplicates an existing wall (same end points either way, same base offset, same ' +
    'level) is skipped and reported, so adjacent rooms can each be drawn as a closed loop sharing an edge; refused only if every segment ' +
    'is a duplicate. With justification "left" / "right" the points are the placement line on that face of the wall (the walls are created on the centerline half a thickness away, corners mitred).',
  params: z.object({
    points: z
      .array(z.array(z.number()))
      .describe('Path vertices [[x, y], …], 2 to 500: the centerline, or the placement face line with justification "left" / "right".'),
    closed: z.boolean().optional().describe('Close the loop back to the first point. Default false.'),
    ...WALL_OPTION_SHAPE,
  }),
  run: (doc, { points, closed = false, ...options }): CommandResult => {
    if (!isVec2List(points, 2) || (closed && points.length < 3)) {
      return noop(doc, 'draw_walls failed: points must be a list of [x, y] (at least 2, or 3 when closed).');
    }
    if (points.length > MAX_WALL_POINTS) {
      return noop(doc, `draw_walls failed: at most ${MAX_WALL_POINTS} points per call (got ${points.length}); split the outline.`);
    }
    const thickness = options.thickness ?? fromMm(doc, 200);
    const path = offsetChain(points.map(toVec2), closed, centrelineShift(justified(options.justification), thickness));
    if (path === null)
      return noop(
        doc,
        'draw_walls failed: a corner is too sharp to mitre the justified walls (the mitre would exceed 4 x half the thickness); split the path or draw the centerline.',
      );
    const segments: Array<readonly [Vec2, Vec2]> = [];
    for (let index = 0; index < path.length - 1; index++) {
      segments.push([path[index] as Vec2, path[index + 1] as Vec2]);
    }
    if (closed) segments.push([path[path.length - 1] as Vec2, path[0] as Vec2]);
    const tilt = resolveTilt(options, path, closed);
    if (typeof tilt === 'string') return noop(doc, `draw_walls failed: ${tilt}.`);
    const build = buildWalls(doc, segments, options, tilt);
    return build.ok ? wallResult(doc, build) : noop(doc, `draw_walls failed: ${build.reason}.`);
  },
});

/**
 * @affects regenerates the wall, its openings and the walls joined to it
 * @failure unknown wall / invalid values / hosted opening would no longer fit -> no-op
 */
export const updateWall = defineCommand({
  name: 'update_wall',
  description:
    'Edit a wall parametrically: move its endpoints, change thickness, height, base offset, material ' +
    'or level. Hosted doors/windows stay attached (refused if one would no longer fit).',
  params: z.object({
    wallId: z.string().describe('Wall element id, e.g. "wall-2".'),
    start: vec2('New centerline start [x, y].').optional(),
    end: vec2('New centerline end [x, y].').optional(),
    thickness: z.number().optional().describe('New thickness (> 0).'),
    height: z.number().optional().describe('New height (> 0).'),
    baseOffset: z
      .number()
      .optional()
      .describe(
        'New elevation above the level of the placement reference (the wall bottom unless verticalReference is middle / top), as in draw_walls. Default: the current placement elevation.',
      ),
    material: z.string().optional().describe('New material name.'),
    levelId: z.string().optional().describe('Move the wall to another level.'),
    justification: justificationSchema
      .optional()
      .describe(
        'New placement of the wall on its placement line (left / center / right face, see draw_walls): the placement line stays where it is and the wall centerline moves half a thickness. ' +
          'A change of thickness of a left / right wall also keeps its placement line (when start / end are not given). The walls joined to it are not moved: re-fit them with update_wall.',
      ),
    verticalReference: verticalReferenceSchema
      .optional()
      .describe(VERTICAL_REFERENCE_TEXT + ' Changing it keeps the placement elevation and moves baseOffset.'),
    tiltDegrees: z
      .number()
      .optional()
      .describe(TILT_TEXT + ' 0 makes the wall vertical again.'),
    planeNormal: z.array(z.number()).length(3).optional().describe(NORMAL_TEXT),
    mirror: z
      .boolean()
      .optional()
      .describe(
        'Mirror the wall about its path: the build-up layers are reversed and a left / right justification moves to the other face (the placement line stays). Needs layers or a left / right justification.',
      ),
  }),
  run: (doc, { wallId, ...params }): CommandResult => {
    const { thickness, height, levelId } = params;
    const building = getBuilding(doc);
    const wall = building.elements[wallId];
    if (!wall || wall.category !== 'wall') return noop(doc, `update_wall failed: no wall '${wallId}'.`);
    if ((thickness !== undefined && thickness <= 0) || (height !== undefined && height <= 0))
      return noop(doc, 'update_wall failed: thickness/height must be > 0.');
    if (levelId !== undefined && !building.levels[levelId]) return noop(doc, `update_wall failed: no level '${levelId}'.`);
    const result = wallAfterUpdate(building, wall, params);
    if (typeof result === 'string') return noop(doc, `update_wall failed: ${result}.`);
    const { updated, held, layersDropped } = result;
    if (distance(updated.start, updated.end) <= 0) return noop(doc, 'update_wall failed: start and end would coincide.');
    if (JSON.stringify(updated) === JSON.stringify(wall))
      return noop(doc, `update_wall: ${wallId} already has these values; nothing changed.`);
    const next = withElement(building, updated);
    const issues = openingFitIssues(next, new Set([wall.levelId, updated.levelId]));
    if (issues.length > 0) return noop(doc, `update_wall refused: ${issues[0]}.`);
    return commitBuilding(
      doc,
      next,
      [wallId],
      `Updated wall ${updated.mark} (${wallId}): [${updated.start.join(', ')}]→[${updated.end.join(', ')}], thickness ` +
        `${updated.thickness}, height ${updated.height}, ${updated.material}${layersDropped ? ' (build-up removed)' : ''}${updated.tilt === undefined ? '' : `, leaning ${updated.tilt}°`}${updated.verticalReference === undefined ? '' : `, ${updated.verticalReference} reference`}${updated.justification === undefined ? '' : `, path on the ${updated.justification} face`}.${held ? ' The centerline moved to keep the placement line; walls joined to it are not moved.' : ''}`,
    );
  },
});

/** Every hosted opening on `levelIds` that no longer fits its wall's built extent / height. */
export function openingFitIssues(building: BuildingModel, levelIds: ReadonlySet<string>): string[] {
  const issues: string[] = [];
  for (const element of Object.values(building.elements)) {
    if (element.category !== 'wall' && element.category !== 'curvedWall') continue;
    if (!levelIds.has(element.levelId)) continue;
    const openings = openingsOf(building, element.id);
    const extent = builtExtent(building, element);
    for (const opening of openings) {
      const error = openingFitError(element, opening, openings, extent);
      if (error) issues.push(error);
    }
  }
  return issues;
}
