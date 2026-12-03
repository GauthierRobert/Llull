/** Coordinate-frame reading of the placement commands that are not `route_pipe` (add_branch, edit_route, add_tie_in_point, auto-routing): S3P-CRD-02. */

import type { Vec3 } from '@core/model/vectors';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { refuse } from '../model';
import type { RouteRequest } from '../autoRoute/problem';
import { resolveRelativeParams } from '../../../systems/coordinates/relativeEntry';
import { routeDirection, routeFrame, routePoint, type RouteBasis } from '../../../systems/coordinates/routeFrame';

/** Description of the `frame` param of the commands below; the same sentence everywhere. */
export const FRAME_PARAM_DESCRIPTION =
  'Coordinate frame the points and directions are given in: a frame id / name (define_coordinate_system, define_ship_frames, "map") or "world". Default: the active frame of set_active_coordinate_system, else world. ' +
  'Only axis-aligned frames are accepted (rotation a multiple of 90 degrees; ship signs allowed; map scale 1): points are converted to world, direction vectors and compass names rotate with the frame axes, lengths, distances and { leg, distance } stay as given, ' +
  'results (data, summary coordinates) stay world. Alignment and off-axis frames are refused (RTE_FRAME_UNSUPPORTED).';

/** The basis of the frame a command reads in (null = world), or the refusal: the mm check comes first, then the frame. */
export function frameBasis(
  doc: CadDocument,
  command: string,
  frame: string | undefined,
  path = 'frame',
): { readonly basis: RouteBasis | null } | CommandResult {
  const found = routeFrame(doc, frame);
  if ('basis' in found && found.basis === null) return found;
  if (doc.units !== 'mm')
    return refuse(doc, command, 'RTE_UNITS_UNSUPPORTED', `plant lengths and catalogue dimensions are mm; this document is in ${doc.units}`);
  if ('error' in found) return refuse(doc, command, 'RTE_FRAME_UNSUPPORTED', found.error, [], frame === undefined ? [] : [path]);
  return found;
}

/** Summary sentence naming the frame; '' in world. */
export const frameSentence = (basis: RouteBasis | null): string =>
  basis === null
    ? ''
    : ` Inputs read in frame ${basis.name}${basis.source === 'active' ? ' (the active system)' : ''}; points are converted to world, lengths stay mm, results are world.`;

/** `data.inputFrame` of a command that read its inputs in a frame (absent in world). */
export const frameData = (basis: RouteBasis | null): { readonly inputFrame?: { frame: string; source: 'explicit' | 'active' } } =>
  basis === null ? {} : { inputFrame: { frame: basis.name, source: basis.source } };

/** Removes the 1e-12 mm noise of a rotated frame (90 degree frames carry cos / sin round-off): whole nanometres; a value too large to scale stays as is. */
const snapped = (value: number): number => {
  const scaled = Math.round(value * 1e6) / 1e6 + 0;
  return Number.isFinite(scaled) ? scaled : value;
};

/**
 * World point of a frame point: snapped to 1e-6 mm when a basis is set (the single snapping place of every frame-read point), unchanged in world.
 * A string is the refusal reason: a coordinate that is not finite in world (the frame offset overflows), or a point the frame cannot place.
 */
export function pointIn(basis: RouteBasis | null, point: readonly number[]): Vec3 | string {
  const world = routePoint(basis, [point[0] as number, point[1] as number, point[2] as number]);
  if (basis === null || typeof world === 'string') return world;
  const out: Vec3 = [snapped(world[0]), snapped(world[1]), snapped(world[2])];
  return out.every(Number.isFinite) ? out : `[${point.join(', ')}] is not a finite point in world (frame ${basis.name} offset overflows)`;
}

/** World vector of a frame direction / displacement vector (rotated, not translated). */
export const vectorIn = (basis: RouteBasis | null, vector: readonly number[]): Vec3 =>
  routeDirection(basis, [vector[0] as number, vector[1] as number, vector[2] as number]) as Vec3;

/** The axis-aligned world box of a frame box: both corners converted, min / max re-taken. */
export function boxIn(
  basis: RouteBasis,
  box: { readonly min: readonly number[]; readonly max: readonly number[] },
): { min: Vec3; max: Vec3 } | string {
  const [a, b] = [pointIn(basis, box.min), pointIn(basis, box.max)];
  if (typeof a === 'string') return a;
  if (typeof b === 'string') return b;
  return {
    min: [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.min(a[2], b[2])],
    max: [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.max(a[2], b[2])],
  };
}

/** World elevation of a frame elevation z (frames only rotate about +Z or flip axis signs, so the frame vertical is the world vertical); a string is the refusal reason. */
function elevationIn(basis: RouteBasis, z: number): number | string {
  const world = pointIn(basis, [0, 0, z]);
  return typeof world === 'string' ? world : world[2];
}

/** The `keepOutBoxes` and `preferElevations` of a settings object read in a frame, in world; a string is the refusal reason. */
export function frameSettings<S extends Pick<RouteRequest, 'keepOutBoxes' | 'preferElevations'>>(
  basis: RouteBasis,
  settings: S,
): S | string {
  const boxes: { min: Vec3; max: Vec3 }[] = [];
  for (const [index, box] of (settings.keepOutBoxes ?? []).entries()) {
    const world = boxIn(basis, box);
    if (typeof world === 'string') return `keepOutBoxes.${index}: ${world}`;
    boxes.push(world);
  }
  const elevations: number[] = [];
  for (const elevation of settings.preferElevations ?? []) {
    const world = elevationIn(basis, elevation);
    if (typeof world === 'string') return world;
    elevations.push(world);
  }
  return {
    ...settings,
    ...(settings.keepOutBoxes === undefined ? {} : { keepOutBoxes: boxes }),
    ...(settings.preferElevations === undefined ? {} : { preferElevations: elevations }),
  };
}

/** A routing request read in a frame, in world: ends (points + directions), keep-out boxes and preferred elevations converted; a string is the refusal reason. */
export function frameRequest(basis: RouteBasis, request: RouteRequest): RouteRequest | string {
  const ends: Partial<Record<'from' | 'to', RouteRequest['from']>> = {};
  for (const side of ['from', 'to'] as const) {
    const end = request[side];
    if ('portId' in end) {
      ends[side] = end;
      continue;
    }
    const point = pointIn(basis, end.point);
    if (typeof point === 'string') return `${side}: ${point}`;
    ends[side] = { point, direction: vectorIn(basis, end.direction) };
  }
  const settings = frameSettings(basis, request);
  if (typeof settings === 'string') return settings;
  return { ...settings, from: ends.from as RouteRequest['from'], to: ends.to as RouteRequest['to'] };
}

/** A routing request in world, with its basis (after the mm check); a refusal result when the frame cannot carry it. */
export function framedRequest<R extends RouteRequest & { readonly frame?: string | undefined }>(
  doc: CadDocument,
  command: string,
  given: R,
): { readonly basis: RouteBasis | null; readonly request: R } | CommandResult {
  const framing = frameBasis(doc, command, given.frame);
  if ('document' in framing) return framing;
  if (framing.basis === null) return { basis: null, request: given };
  const world = frameRequest(framing.basis, given);
  if (typeof world === 'string')
    return refuse(doc, command, 'RTE_FRAME_UNSUPPORTED', world, [], given.frame === undefined ? [] : ['frame']);
  return { basis: framing.basis, request: world as R };
}

/**
 * Relative points (`{ relativeTo, offset }`, S3P-CRD-06) of a command's params resolved to the frame it reads, before its own frame conversion: the single entry of every piping
 * route / placement command. `frameFor` names the frame at a location (a command-wide `frame`, or a per-line one). Params without a relative point come back unchanged.
 * @failure unknown frame -> RTE_FRAME_UNSUPPORTED (the code the command's frame check gives); unresolvable target -> RTE_RELATIVE_INVALID
 */
export function relativeResolved<P>(
  doc: CadDocument,
  command: string,
  params: P,
  frameFor: (path: readonly (string | number)[]) => string | undefined,
): { readonly params: P } | CommandResult {
  const resolved = resolveRelativeParams(doc, params, frameFor, { frame: 'RTE_FRAME_UNSUPPORTED', relative: 'RTE_RELATIVE_INVALID' });
  return 'error' in resolved ? refuse(doc, command, resolved.code, resolved.error) : resolved;
}
