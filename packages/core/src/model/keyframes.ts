/**
 * Keyframe tracks (RV1 RV-M8, `CadDocument.keyframes`): one track per (target, property) holding timed values the renderer and the viewport player
 * interpolate (`geometry/keyframePose.ts`). Plain JSON data; nothing here is derived.
 */

import type { Vec3 } from './vectors';
import { isFiniteNumber, isPositiveNumber } from '../lib/isFiniteNumber';
import { isHexColor } from '../lib/isHexColor';

export const KEYFRAME_PROPERTIES = [
  'position',
  'rotation',
  'scale',
  'color',
  'intensity',
  'lightColor',
  'coneAngle',
  'focalLength',
  'focusDistance',
  'fStop',
] as const;

export type KeyframeProperty = (typeof KEYFRAME_PROPERTIES)[number];

export const KEYFRAME_INTERPOLATIONS = ['linear', 'step', 'ease'] as const;

type KeyframeInterpolation = (typeof KEYFRAME_INTERPOLATIONS)[number];

export type KeyframeValue = number | Vec3 | string;

/** Shape of the value of a property: a 3-vector, a `#rrggbb` colour or a number. */
export type KeyframeValueKind = 'vec3' | 'colour' | 'scalar';

export const keyframeValueKind = (property: KeyframeProperty): KeyframeValueKind =>
  property === 'position' || property === 'rotation' || property === 'scale'
    ? 'vec3'
    : property === 'color' || property === 'lightColor'
      ? 'colour'
      : 'scalar';

/** Per-track and per-document bounds (a track holds at most this many keys, a document at most this many tracks). */
export const MAX_KEYS_PER_TRACK = 1000;
export const MAX_KEYFRAME_TRACKS = 2000;

/** Interpolation applies from this key to the next one. */
export interface Keyframe {
  /** Seconds, >= 0. */
  readonly t: number;
  readonly value: KeyframeValue;
  readonly interpolation: KeyframeInterpolation;
}

/**
 * @invariant keys is non-empty with t finite, >= 0 and strictly ascending; every value has the shape of `property`; at most one track per (targetId, property)
 */
export interface KeyframeTrack {
  readonly id: string;
  /** Entity id, or group id for `position` / `rotation` (offsets applied to the members). */
  readonly targetId: string;
  readonly property: KeyframeProperty;
  readonly keys: readonly Keyframe[];
}

const isVec3Value = (value: unknown): value is Vec3 => Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);

/** What is wrong with `value` as a value of `property` (shape and range), or null. */
export function keyframeValueProblem(property: KeyframeProperty, value: unknown): string | null {
  switch (keyframeValueKind(property)) {
    case 'vec3':
      if (!isVec3Value(value)) return `${property} needs 3 finite numbers [x, y, z]`;
      return property === 'scale' && !value.every((c) => c > 0) ? 'scale needs every component > 0' : null;
    case 'colour':
      return isHexColor(value) ? null : `${property} needs a #rrggbb colour`;
    case 'scalar':
      if (property === 'intensity') return isFiniteNumber(value) && value >= 0 ? null : 'intensity needs a finite number >= 0';
      if (property === 'coneAngle')
        return isPositiveNumber(value) && value <= Math.PI / 2 ? null : 'coneAngle needs a number in (0, pi/2] radians';
      return isPositiveNumber(value) ? null : `${property} needs a finite number > 0`;
  }
}

/** Index of the key of `keys` at time `t` (within 1e-9 s), or -1. */
export const keyIndexAt = (keys: readonly Keyframe[], t: number): number => keys.findIndex((key) => Math.abs(key.t - t) <= 1e-9);

/** Time of the last key over all tracks (0 for none). */
export function keyframeDuration(tracks: readonly KeyframeTrack[]): number {
  return tracks.reduce((end, track) => Math.max(end, track.keys[track.keys.length - 1]?.t ?? 0), 0);
}
