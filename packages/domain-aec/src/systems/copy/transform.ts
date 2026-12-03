/**
 * The geometric transform of a copy (TR-S3P-16, algorithm §5.6): a translation with an optional rotation about a vertical axis, or a reflection in a plane (q, n):
 * p' = p - 2 ((p - q) . n) n, d' = d - 2 (d . n) n. A reflection reverses handedness, so an equipment frame (location, plan angle) is re-expressed as a right-handed frame
 * whose local x or y axis is negated (`flip`); stored local data of the equipment (free nozzle positions, service ports, assembly parts) is flipped the same way.
 * @invariant pure; points and directions are finite; the plane normal is a unit vector
 */

import type { Vec2, Vec3 } from '@core/model/vectors';

export type Flip = 'x' | 'y';

export interface FrameImage {
  readonly location: Vec2;
  readonly angle: number;
  /** The local axis of the ORIGINAL frame that was negated (mirror only): the stored local data of the object must be flipped along it. */
  readonly flip: Flip | null;
}

export interface CopyTransform {
  readonly kind: 'copy' | 'mirror';
  /** Plan rotation of the transform in radians (copy), 0 for a mirror. */
  readonly rotation: number;
  /** Translation of the z axis (copy); a mirror has none. */
  readonly dz: number;
  point(p: Vec3): Vec3;
  direction(d: Vec3): Vec3;
  /** Image of an equipment frame; null when the transform cannot keep a right-handed vertical frame (a horizontal mirror plane). `prefer` forces the negated local axis. */
  frame(location: Vec2, angle: number, prefer?: Flip): FrameImage | null;
  /** Image of a plan angle of a direction line (a rolled section, a bearing bar) in radians. */
  angle(phi: number): number;
  /** Whether the plane keeps the vertical axis (a mirror in a vertical plane, or any copy). */
  readonly vertical: boolean;
  /** Linear part of the plan map, row-major [a, b, c, d]: x' = a x + b y, y' = c x + d y (the vertical part of a tilted mirror plane is not represented). */
  readonly linear: readonly [number, number, number, number];
}

export const TOLERANCE = 1e-9;

const norm = (angle: number): number => {
  let value = angle % (2 * Math.PI);
  if (value > Math.PI) value -= 2 * Math.PI;
  if (value <= -Math.PI) value += 2 * Math.PI;
  return value + 0;
};

/** A translation by `offset` after a rotation of `rotationRad` about the vertical axis through `origin`. */
export function copyTransform(offset: Vec3, rotationRad: number, origin: Vec3): CopyTransform {
  const [cos, sin] = [Math.cos(rotationRad), Math.sin(rotationRad)];
  const rotate = (x: number, y: number): [number, number] => [cos * x - sin * y, sin * x + cos * y];
  const point = (p: Vec3): Vec3 => {
    const [x, y] = rotate(p[0] - origin[0], p[1] - origin[1]);
    return [origin[0] + x + offset[0], origin[1] + y + offset[1], p[2] + offset[2]];
  };
  return {
    kind: 'copy',
    rotation: rotationRad,
    dz: offset[2],
    point,
    direction: (d) => {
      const [x, y] = rotate(d[0], d[1]);
      return [x, y, d[2]];
    },
    frame: (location, angle) => {
      const moved = point([location[0], location[1], 0]);
      return { location: [moved[0], moved[1]], angle: angle + rotationRad, flip: null };
    },
    angle: (phi) => phi + rotationRad,
    vertical: true,
    linear: [cos, -sin, sin, cos],
  };
}

/** A reflection in the plane through `q` with unit normal `n`. */
export function mirrorTransform(q: Vec3, n: Vec3): CopyTransform {
  const reflect = (v: Vec3, from: Vec3): Vec3 => {
    const depth = (v[0] - from[0]) * n[0] + (v[1] - from[1]) * n[1] + (v[2] - from[2]) * n[2];
    return [v[0] - 2 * depth * n[0], v[1] - 2 * depth * n[1], v[2] - 2 * depth * n[2]];
  };
  const vertical = Math.abs(n[2]) <= TOLERANCE;
  // linear part of the plan reflection L = I - 2 n2 n2^T (valid for a vertical plane)
  const l: [[number, number], [number, number]] = [
    [1 - 2 * n[0] * n[0], -2 * n[0] * n[1]],
    [-2 * n[0] * n[1], 1 - 2 * n[1] * n[1]],
  ];
  return {
    kind: 'mirror',
    rotation: 0,
    dz: 0,
    vertical,
    linear: [l[0][0], l[0][1], l[1][0], l[1][1]],
    point: (p) => reflect(p, q),
    direction: (d) => reflect(d, [0, 0, 0]),
    frame: (location, angle, prefer) => {
      if (!vertical) return null;
      const moved = reflect([location[0], location[1], 0], q);
      const [c, s] = [Math.cos(angle), Math.sin(angle)];
      // M = L R(angle); M e1 is the image of the local x axis
      const column: [number, number] = [l[0][0] * c + l[0][1] * s, l[1][0] * c + l[1][1] * s];
      const viaX = norm(Math.atan2(-column[1], -column[0]));
      const viaY = norm(Math.atan2(column[1], column[0]));
      const flip: Flip = prefer ?? (Math.abs(viaX) <= Math.abs(viaY) + TOLERANCE ? 'x' : 'y');
      return { location: [moved[0], moved[1]], angle: flip === 'x' ? viaX : viaY, flip };
    },
    // a line at angle phi reflected in a plane whose trace has angle lambda = angle(n) + pi / 2: phi' = 2 lambda - phi
    angle: (phi) => 2 * (Math.atan2(n[1], n[0]) + Math.PI / 2) - phi,
    // the plan angle is only meaningful for vertical planes
  };
}

/** The negation of one local axis of an equipment frame (the part of a mirror an object keeps in its own data). */
export const flipLocal = (v: Vec3, flip: Flip | null): Vec3 =>
  flip === 'x' ? [-v[0], v[1], v[2]] : flip === 'y' ? [v[0], -v[1], v[2]] : v;

export const flipPlan = (v: readonly [number, number], flip: Flip | null): [number, number] =>
  flip === 'x' ? [-v[0], v[1]] : flip === 'y' ? [v[0], -v[1]] : [v[0], v[1]];

/** Distance between two points. */
export const distance3 = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/** Unit normal of a plane given by any non-zero vector, or null for a zero / non-finite one. */
export function unitNormal(n: readonly number[]): Vec3 | null {
  const [x, y, z] = [n[0] ?? Number.NaN, n[1] ?? Number.NaN, n[2] ?? Number.NaN];
  const length = Math.hypot(x, y, z);
  return Number.isFinite(length) && length > 1e-12 ? [x / length, y / length, z / length] : null;
}

/** Whether the plan map sends the axes to the axes (a signed permutation): `swap` when x and y trade places (a footing's width and length). Null otherwise. */
export function axisAligned(transform: Pick<CopyTransform, 'linear'>): { readonly swap: boolean } | null {
  const [a, b, c, d] = transform.linear;
  const near = (value: number, target: number): boolean => Math.abs(value - target) <= 1e-9;
  const zero = (value: number): boolean => near(value, 0);
  const unit = (value: number): boolean => near(Math.abs(value), 1);
  if (unit(a) && zero(b) && zero(c) && unit(d)) return { swap: false };
  if (zero(a) && unit(b) && unit(c) && zero(d)) return { swap: true };
  return null;
}

/** The parameters of a transform, stored with a linked copy so the replica can be re-derived from its source later. */
export type TransformSpec =
  | { readonly kind: 'copy'; readonly offset: Vec3; readonly rotation: number; readonly origin: Vec3 }
  | { readonly kind: 'mirror'; readonly point: Vec3; readonly normal: Vec3 };

export const transformOf = (spec: TransformSpec): CopyTransform =>
  spec.kind === 'copy' ? copyTransform(spec.offset, spec.rotation, spec.origin) : mirrorTransform(spec.point, spec.normal);
