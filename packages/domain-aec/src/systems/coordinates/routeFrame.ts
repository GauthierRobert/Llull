/** Frame-relative routing inputs (S3P-CRD-02): start / via / end points and compass leg directions given in a frame, converted once to world. Exact only for axis-aligned frames. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { COMPASS_NAMES, directionLabel, type Compass } from '../shared/linearRoute';
import { inputFrame, toWorldPoint, type InputFrame } from './inputFrame';
import { effectiveMapConversion } from './mapConversion';

const AXIS_TOLERANCE = 1e-9;

/** A frame whose axes are world axes up to sign: `columns[i]` is the world unit vector of frame axis i (exact -1 / 0 / 1 components). */
export interface RouteBasis {
  readonly input: InputFrame;
  readonly name: string;
  readonly source: 'explicit' | 'active';
  readonly columns: readonly [Vec3, Vec3, Vec3];
}

const snapped = (column: Vec3): Vec3 | null => {
  const norm = Math.hypot(column[0], column[1], column[2]);
  if (!(norm > 0)) return null;
  const unit = column.map((value) => value / norm) as unknown as Vec3;
  const hit = unit.findIndex((value) => Math.abs(Math.abs(value) - 1) < AXIS_TOLERANCE);
  if (hit < 0 || unit.some((value, axis) => axis !== hit && Math.abs(value) > AXIS_TOLERANCE)) return null;
  return [0, 1, 2].map((axis) => (axis === hit ? Math.sign(unit[axis] as number) : 0)) as unknown as Vec3;
};

/**
 * The routing basis of the frame a command names (or the active one); `{ basis: null }` = world; `{ error }` = a frame that cannot carry compass directions exactly
 * (alignment, map with scale != 1, rotation not a multiple of 90 degrees) or an unknown frame: never silently world.
 */
export function routeFrame(
  doc: CadDocument,
  reference: string | undefined,
): { readonly basis: RouteBasis | null } | { readonly error: string } {
  const input = inputFrame(doc, reference);
  if ('error' in input) return input;
  const { frame } = input;
  if (frame === null) return { basis: null };
  const where = `${input.source === 'active' ? 'the active frame' : 'frame'} ${frame.name}`;
  const hint = 'pass frame "world", an axis-aligned frame (rotation a multiple of 90 degrees) or clear the active frame';
  if (frame.kind === 'alignment') return { error: `${where} is an alignment frame: compass legs have no station / offset form; ${hint}` };
  if (frame.kind === 'map') {
    const map = effectiveMapConversion(doc)?.map;
    if (map === undefined || Math.abs(map.scale - 1) > 1e-12)
      return {
        error: `${where} has map scale ${map?.scale ?? 'unknown'}: leg lengths are mm and would disagree with scaled coordinates; ${hint}`,
      };
  }
  const origin = frame.toWorld([0, 0, 0]);
  const axes = [frame.toWorld([1, 0, 0]), frame.toWorld([0, 1, 0]), frame.toWorld([0, 0, 1])];
  if (origin === null || axes.some((axis) => axis === null)) return { error: `${where} has no world position at its origin; ${hint}` };
  const columns = axes.map((axis) =>
    snapped([(axis as Vec3)[0] - origin[0], (axis as Vec3)[1] - origin[1], (axis as Vec3)[2] - origin[2]]),
  );
  if (columns.some((column) => column === null))
    return {
      error: `${where} is rotated off the world axes (not a multiple of 90 degrees): compass legs cannot be converted exactly; ${hint}`,
    };
  return {
    basis: {
      input,
      name: frame.name,
      source: input.source === 'active' ? 'active' : 'explicit',
      columns: columns as unknown as RouteBasis['columns'],
    },
  };
}

/** World direction of a compass name or vector given in the frame (identity without a basis). */
export function routeDirection<D extends Compass | readonly number[]>(basis: RouteBasis | null, direction: D): D | Compass | Vec3 {
  if (basis === null) return direction;
  const local: Vec3 =
    typeof direction === 'string'
      ? ([0, 0, 0].map((_, axis) =>
          COMPASS_NAMES.indexOf(direction) >> 1 === axis ? (direction.startsWith('-') ? -1 : 1) : 0,
        ) as unknown as Vec3)
      : [direction[0] as number, direction[1] as number, direction[2] as number];
  const world = [0, 1, 2].map((axis) =>
    local.reduce((sum, value, k) => sum + value * ((basis.columns[k] as Vec3)[axis] as number), 0),
  ) as unknown as Vec3;
  return typeof direction === 'string' ? directionLabel(world) : world;
}

/** World point of a point given in the frame (a ship frame label may lead); a string is the refusal reason. Identity without a basis. */
export function routePoint(basis: RouteBasis | null, point: readonly [number | string, number, number]): Vec3 | string {
  if (basis === null) return [point[0] as number, point[1], point[2]];
  return toWorldPoint(basis.input, point);
}

/** Summary fragment naming the frame; '' without one. */
export const routeNote = (basis: RouteBasis | null, start?: Vec3 | undefined): string =>
  basis === null
    ? ''
    : ` Inputs read in frame ${basis.name}${basis.source === 'active' ? ' (the active system)' : ''}${start === undefined ? '' : `: start world [${start.map((v) => Math.round(v * 1e6) / 1e6).join(', ')}]`}; compass legs follow the frame axes, lengths stay mm.`;

/** `data.inputFrame` of a routed command (absent without a frame). */
export const routeData = (
  basis: RouteBasis | null,
  start: Vec3 | undefined,
): { readonly inputFrame?: { frame: string; source: 'explicit' | 'active'; startWorld: Vec3 | null } } =>
  basis === null ? {} : { inputFrame: { frame: basis.name, source: basis.source, startWorld: start === undefined ? null : start } };
