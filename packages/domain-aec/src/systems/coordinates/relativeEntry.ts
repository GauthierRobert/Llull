/**
 * Target-relative point entry (S3P-CRD-06, FR-S3P-25): a point of a frame-aware command may be given as `{ relativeTo, offset }` instead of `[x, y, z]`. The anchor
 * (an object's bounding-box centre, a service / equipment / tie-in / run-end port, a radial grid intersection, or the previous point of the same list) is found in
 * world, the offset is read along the axes of the command's input frame, and the sum is converted back to that frame once, here, so the command's own frame
 * conversion (`toWorldPoint`, `routePoint`) stays the only one. Commands list themselves in RELATIVE_ENTRY_COMMANDS.
 * @invariant pure; an unknown target, an alignment frame (no axes to read an offset along), a `previous` without a previous point or a non-finite result is a reason string, never a throw and never silently world
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { z } from '@core/commands/schema';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { boxExtent, elementBoxes } from '../../industrial/clash/clashBoxes';
import { getBuilding } from '../../building/model';
import { resolvePortId } from '../../plant/piping/ports';
import { resolveServicePort } from '../ports/model';
import { inputFrame, type InputFrame } from './inputFrame';
import { placementOf } from './placement';

/** Commands whose point inputs accept the relativeTo form (kept in step with the commands that call `resolveRelative*`; contract-tested). */
export const RELATIVE_ENTRY_COMMANDS: readonly string[] = [
  'define_space',
  'define_space_along_path',
  'route_duct',
  'route_containment',
  'route_pipe',
  'add_branch',
  'edit_route',
  'add_tie_in_point',
  'route_problem',
  'auto_route_pipe',
  'route_lines_order',
  'auto_route_lines',
  'add_radial_grid',
  'add_vessel',
  'add_process_column',
  'add_heat_exchanger',
  'add_storage_tank',
  'add_pump',
  'add_air_cooler',
  'add_fired_heater',
  'add_compressor',
  'add_filter_vessel',
  'add_skid',
  'add_designed_equipment',
];

const finite = z.number().refine(Number.isFinite, 'finite number');

export const relativePointSchema = z
  .object({
    relativeTo: z
      .object({
        object: z.string().min(1).describe('Mark of equipment or id of a building element: its bounding-box centre.').optional(),
        port: z
          .string()
          .min(1)
          .describe('A port id: "<equipment mark>:<nozzle or service port mark>", a tie-in id (tie-3) or "<runId>:start|end".')
          .optional(),
        gridPoint: z
          .object({
            grid: z.string().min(1).describe('Id or name of a radial grid.'),
            angleDeg: z.number().describe('One of the grid angles (give angleDeg or angleLabel).').optional(),
            angleLabel: z.string().describe('Label of one grid line (give angleDeg or angleLabel).').optional(),
            radiusMm: z.number().describe('One of the grid radii, mm.'),
            elevation: z.union([z.string(), z.number()]).describe('Elevation plane id / name or world mm (default 0).').optional(),
          })
          .describe('A radial grid intersection (as grid_point).')
          .optional(),
        previous: z.literal(true).describe('The previous point of the same list (polyline, box corners): "@" relative entry.').optional(),
      })
      .describe('The anchor: give exactly one of object, port, gridPoint, previous.'),
    offset: z
      .array(finite)
      .min(2)
      .max(3)
      .describe(
        '[dx, dy, dz] (dz optional, default 0) from the anchor, mm, along the axes of the input frame (world axes without a frame).',
      )
      .optional(),
  })
  .describe('A point relative to a target: { relativeTo: { object | port | gridPoint | previous }, offset [dx, dy, dz] }.');

export type RelativePoint = z.infer<typeof relativePointSchema>;
export type PointInput = readonly number[] | RelativePoint;

/** Sentence for a command `description` / param `.describe()`: the relative form every frame-aware point accepts. */
export const RELATIVE_ENTRY_HINT =
  'Each point may instead be { relativeTo: { object: "<mark or id>" | port: "<port id>" | gridPoint: { grid, angleDeg | angleLabel, radiusMm, elevation? } | previous: true }, offset: [dx, dy, dz] }: ' +
  'the anchor is the object bounding-box centre / the port / the grid intersection / the previous point of the same list, the offset is read along the axes of the input frame (mm), and the result is used exactly like a typed point.';

export const isRelativePoint = (value: unknown): value is RelativePoint =>
  typeof value === 'object' && value !== null && !Array.isArray(value) && 'relativeTo' in value;

/** World position of the object's bounding-box centre (its placement point when it has no solid boxes), or why not. */
function objectCentre(doc: CadDocument, reference: string): Vec3 | string {
  const placement = placementOf(doc, reference);
  if (placement === null) return `no placed equipment or element "${reference}"`;
  const building = getBuilding(doc);
  const element = building.elements[placement.id];
  const boxes = element === undefined ? [] : elementBoxes(doc, building, element).map(boxExtent);
  if (boxes.length === 0) return placement.point;
  const centre = (axis: 0 | 1 | 2): number => (minOf(boxes.map((box) => box.min[axis])) + maxOf(boxes.map((box) => box.max[axis]))) / 2;
  return [centre(0), centre(1), centre(2)];
}

function portPosition(doc: CadDocument, portId: string): Vec3 | string {
  const universal = resolvePortId(doc, portId);
  if (universal.ok) return universal.port.spec.position;
  const service = resolveServicePort(doc, portId);
  return service === null ? universal.message : service.position;
}

function gridIntersection(doc: CadDocument, grid: NonNullable<RelativePoint['relativeTo']['gridPoint']>): Vec3 | string {
  const result = execute(doc, 'grid_point', grid);
  const point = (result.data as { point?: Vec3 } | undefined)?.point;
  return point === undefined ? result.summary : point;
}

/** The anchor of a relative point in world mm, or why it has none. `previousWorld` is the previous point of the list in world mm. */
function anchorOf(doc: CadDocument, relative: RelativePoint, previousWorld: Vec3 | undefined): Vec3 | string {
  const { object, port, gridPoint, previous } = relative.relativeTo;
  const given = [object, port, gridPoint, previous].filter((value) => value !== undefined).length;
  if (given !== 1) return 'relativeTo needs exactly one of object, port, gridPoint, previous';
  if (object !== undefined) return objectCentre(doc, object);
  if (port !== undefined) return portPosition(doc, port);
  if (gridPoint !== undefined) return gridIntersection(doc, gridPoint);
  return previousWorld ?? 'relativeTo.previous needs an earlier point in the same list';
}

/**
 * Frame coordinates of a relative point: anchor + offset along the frame axes, converted back to the frame (world coordinates in world). A string is the reason it cannot be resolved.
 * @failure alignment frame (no axes to read an offset along) -> reason; offset of 2 numbers = dz 0
 */
export function resolveRelativePoint(doc: CadDocument, input: InputFrame, relative: RelativePoint, previous?: Vec3): Vec3 | string {
  const { frame } = input;
  if (frame !== null && !frame.affine)
    return `${frame.name} is an alignment frame: a relative offset has no axes there; give the point as station / offset or pass frame "world"`;
  const previousWorld = previous === undefined ? undefined : frame === null ? previous : (frame.toWorld(previous) ?? undefined);
  const anchor = anchorOf(doc, relative, previousWorld);
  if (typeof anchor === 'string') return anchor;
  const offset: Vec3 = [relative.offset?.[0] ?? 0, relative.offset?.[1] ?? 0, relative.offset?.[2] ?? 0];
  let world: Vec3;
  if (frame === null) world = [anchor[0] + offset[0], anchor[1] + offset[1], anchor[2] + offset[2]];
  else {
    const [origin, shifted] = [frame.toWorld([0, 0, 0]), frame.toWorld(offset)];
    if (origin === null || shifted === null) return `frame ${frame.name} has no world position at its origin`;
    world = [anchor[0] + shifted[0] - origin[0], anchor[1] + shifted[1] - origin[1], anchor[2] + shifted[2] - origin[2]];
  }
  const local = frame === null ? world : frame.fromWorld(world);
  if (local === null) return `the point has no coordinates in frame ${frame?.name ?? 'world'}`;
  return local.every(Number.isFinite) ? local : 'the relative point is not finite';
}

/**
 * Typed points of a list in the input frame: arrays pass through, relative points are resolved in order (`previous` is the point before it in the list, already resolved).
 * @invariant `dimension` 2 keeps x, y of a resolved point (a typed array passes through unchanged)
 * @failure the first unresolvable entry -> { error: "point <index>: <reason>" } (a command refuses with its own frame code)
 */
export function resolvePointList(
  doc: CadDocument,
  frameReference: string | undefined,
  points: readonly PointInput[],
  dimension: 2 | 3 = 3,
): { readonly points: number[][] } | { readonly error: string } {
  if (!points.some(isRelativePoint)) return { points: points.map((point) => [...(point as readonly number[])]) };
  const input = inputFrame(doc, frameReference);
  if ('error' in input) return input;
  const out: number[][] = [];
  for (const [index, point] of points.entries()) {
    if (!isRelativePoint(point)) {
      out.push([...point]);
      continue;
    }
    const previous = out.at(-1);
    const resolved = resolveRelativePoint(
      doc,
      input,
      point,
      previous === undefined ? undefined : ([previous[0], previous[1], previous.length > 2 ? previous[2] : 0] as unknown as Vec3),
    );
    if (typeof resolved === 'string') return { error: `point ${index}: ${resolved}` };
    out.push(dimension === 2 ? [resolved[0], resolved[1]] : [...resolved]);
  }
  return { points: out };
}

/** One point (`previous` is not available): a typed array passes through, a relative point is resolved; the 2-D flavour keeps x, y only. */
export function resolvePoint(
  doc: CadDocument,
  frameReference: string | undefined,
  point: PointInput,
  dimension: 2 | 3 = 3,
): { readonly point: number[] } | { readonly error: string } {
  const resolved = resolvePointList(doc, frameReference, [point], dimension);
  if ('error' in resolved) return { error: resolved.error.replace(/^point 0: /, '') };
  const first = resolved.points[0] as number[];
  return { point: dimension === 2 ? [first[0] as number, first[1] as number] : first };
}

/**
 * The start point of a route command: a typed array passes through, a relative point is resolved in the frame the command reads (before `routePoint` converts it to world); `point` is undefined when none was given.
 * `codes` names the command's refusal codes: an unknown frame is reported with `frame` (as routeFrame would), any other problem with `relative`.
 */
export function resolveStartPoint(
  doc: CadDocument,
  frameReference: string | undefined,
  point: unknown,
  codes: { readonly frame: string; readonly relative: string },
): { readonly point: number[] | undefined } | { readonly error: string; readonly code: string } {
  if (!isRelativePoint(point)) return { point: point as number[] | undefined };
  const input = inputFrame(doc, frameReference);
  if ('error' in input) return { error: input.error, code: codes.frame };
  const resolved = resolvePoint(doc, frameReference, point, 3);
  return 'error' in resolved ? { error: resolved.error, code: codes.relative } : { point: resolved.point };
}

/**
 * A `[x, y, z]` point param that also accepts `{ relativeTo, offset }`. The type stays `Vec3` (as `looseVec2` in core does): the command reads the point only after
 * `resolveRelativeParams` has replaced every relative object of its params by the resolved array, so the run never sees one.
 */
export function relativeVec3(description: string): z.ZodType<Vec3> {
  return z
    .union([z.array(z.number()).length(3), relativePointSchema])
    .describe(`${description} ${RELATIVE_ENTRY_HINT}`) as unknown as z.ZodType<Vec3>;
}

type Path = readonly (string | number)[];

interface Walk {
  readonly doc: CadDocument;
  readonly frameFor: (path: Path) => string | undefined;
  readonly codes: { readonly frame: string; readonly relative: string };
}

const isPoint = (value: unknown): value is number[] =>
  Array.isArray(value) && value.length >= 2 && value.every((entry) => typeof entry === 'number');

class RelativeFailure {
  constructor(
    readonly error: string,
    readonly code: string,
  ) {}
}

/** Copy of `value` with every relative point resolved; throws a failure object (caught by the caller) so the walk stays linear and simple. */
function walk(context: Walk, value: unknown, path: Path, previous?: number[]): unknown {
  if (isRelativePoint(value)) {
    const frameReference = context.frameFor(path);
    const input = inputFrame(context.doc, frameReference);
    if ('error' in input) throw new RelativeFailure(`${path.join('.')}: ${input.error}`, context.codes.frame);
    const resolved = resolveRelativePoint(
      context.doc,
      input,
      value,
      previous === undefined
        ? undefined
        : [previous[0] as number, previous[1] as number, previous.length > 2 ? (previous[2] as number) : 0],
    );
    if (typeof resolved === 'string') throw new RelativeFailure(`${path.join('.')}: ${resolved}`, context.codes.relative);
    return [...resolved];
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    value.forEach((entry, index) => {
      const before = out[index - 1];
      out.push(walk(context, entry, [...path, index], isPoint(before) ? before : undefined));
    });
    return out;
  }
  if (typeof value === 'object' && value !== null)
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, walk(context, entry, [...path, key])]));
  return value;
}

/**
 * Every relative point anywhere in a command's params resolved to the frame the command reads (`frameFor(path)` names it per location: a command-wide `frame`, or a per-line one),
 * in ONE place: each route / placement command calls it first, before its own frame conversion (`pointIn` / `routePoint`). The same object is returned when nothing is relative.
 * An unknown frame is reported with `codes.frame` (as the command's own frame check would), any other problem with `codes.relative`.
 */
export function resolveRelativeParams<P>(
  doc: CadDocument,
  params: P,
  frameFor: (path: Path) => string | undefined,
  codes: { readonly frame: string; readonly relative: string },
): { readonly params: P } | { readonly error: string; readonly code: string } {
  if (!JSON.stringify(params).includes('"relativeTo"')) return { params };
  try {
    return { params: walk({ doc, frameFor, codes }, params, []) as P };
  } catch (failure) {
    if (failure instanceof RelativeFailure) return { error: failure.error, code: failure.code };
    throw failure;
  }
}
