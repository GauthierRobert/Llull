/**
 * Camera of a photo from user-picked correspondences: normalised DLT for the start, then Levenberg-Marquardt on rotation, translation and focal
 * length. Named assumptions: pinhole camera, square pixels, principal point at the image centre, NO lens distortion. Convention: the pinhole
 * frame is x right, y down, z forward, so `u = cx + f x / z`, `v = cy + f y / z` (the raster's perspective, `rasterScene.ts`).
 */

import { sample } from '../../../lib/sample';
import type { Vec3 } from '../../../model/types';
import { levenbergMarquardt } from '../../../model/materialLaws/levenbergMarquardt';
import { hypotOf } from '../../../lib/hypotOf';
import { jacobiRotate, symmetricEigen } from '../../../lib/symmetricEigen';

export interface PointPair {
  readonly model: Vec3;
  /** Pixels of the analysis image: x right, y down, (0, 0) the top-left corner. */
  readonly image: readonly [number, number];
}

export interface FittedCamera {
  readonly position: Vec3;
  readonly forward: Vec3;
  /** Up vector of the camera in model axes (the image's up direction). */
  readonly up: Vec3;
  readonly fovDeg: number;
  readonly focalPx: number;
  /** Root-mean-square distance in pixels between the picked image points and the projected model points. */
  readonly reprojectionErrorPx: number;
}

export type CameraFit = FittedCamera | { readonly code: 'PHOTO_CAMERA_INVALID'; readonly message: string };

/** Fewest correspondences accepted: the 11 degrees of a general DLT need 6; here 7 unknowns, so 6 give a redundant fit. */
export const MIN_PAIRS = 6;
/** Eigenvalue ratio of the model points' covariance below which they are collinear or coplanar (the DLT is rank-deficient). */
const DEGENERACY_RATIO = 1e-6;

type Matrix = number[][];

const cell = (a: Matrix, i: number, j: number): number => (a[i] as number[])[j] as number;
const centredAt = (points: readonly (readonly [number, number])[], k: number): readonly [number, number] =>
  points[k] as readonly [number, number];
type Mat3 = readonly [Vec3, Vec3, Vec3];

const invalid = (message: string): CameraFit => ({ code: 'PHOTO_CAMERA_INVALID', message });
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const unit = (a: Vec3): Vec3 => {
  const n = hypotOf(a);
  return [a[0] / n, a[1] / n, a[2] / n];
};

/** Rodrigues rotation matrix (rows) of the rotation vector `w`. */
function rodrigues(w: Vec3): Mat3 {
  const angle = hypotOf(w);
  if (angle < 1e-300)
    return [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
    ];
  const [x, y, z] = [w[0] / angle, w[1] / angle, w[2] / angle];
  const [c, s] = [Math.cos(angle), Math.sin(angle)];
  const k = 1 - c;
  return [
    [c + x * x * k, x * y * k - z * s, x * z * k + y * s],
    [y * x * k + z * s, c + y * y * k, y * z * k - x * s],
    [z * x * k - y * s, z * y * k + x * s, c + z * z * k],
  ];
}

const multiply = (a: Mat3, b: Mat3): Mat3 => {
  const col = (j: number): Vec3 => [sample(b[0], j), sample(b[1], j), sample(b[2], j)];
  const row = (r: Vec3): Vec3 => [dot(r, col(0)), dot(r, col(1)), dot(r, col(2))];
  return [row(a[0]), row(a[1]), row(a[2])];
};

/** Collinear or coplanar model points make the DLT rank-deficient. */
function degenerate(points: readonly Vec3[]): string | null {
  const n = points.length;
  const average = (a: number): number => points.reduce((sum, p) => sum + sample(p, a), 0) / n;
  const mean: Vec3 = [average(0), average(1), average(2)];
  const cov = (a: number, b: number): number =>
    points.reduce((sum, p) => sum + (sample(p, a) - sample(mean, a)) * (sample(p, b) - sample(mean, b)), 0) / n;
  const axes = symmetricEigen([cov(0, 0), cov(1, 1), cov(2, 2), cov(0, 1), cov(0, 2), cov(1, 2)]);
  if (axes === null) return 'the model points have no spread';
  const [small, middle, large] = axes.moments;
  if (!(large > 1e-12)) return 'the model points coincide';
  if (middle <= DEGENERACY_RATIO * large) return 'the model points are collinear';
  if (small <= DEGENERACY_RATIO * large)
    return 'the model points are coplanar (a single plane cannot fix the focal length and the pose; pick points off the plane)';
  return null;
}

/** Eigenvector of the smallest eigenvalue of the symmetric matrix `a` (cyclic Jacobi, fixed sweep order). */
function smallestEigenvector(a: Matrix): number[] {
  const n = a.length;
  const v: Matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
  for (let sweep = 0; sweep < 60; sweep++) {
    let off = 0;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += cell(a, p, q) ** 2;
    if (off < 1e-26) break;
    for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) jacobiRotate(a, v, p, q);
  }
  let best = 0;
  for (let i = 1; i < n; i++) if (cell(a, i, i) < cell(a, best, best)) best = i;
  return v.map((row) => sample(row, best));
}

/**
 * Start camera from the normalised DLT. The 12 x 12 normal equations `A^T A` stand in for an SVD of `A`: Hartley's normalisation (points centred and scaled)
 * keeps their conditioning acceptable, and the Levenberg-Marquardt refinement removes the remaining algebraic bias.
 * Returns rotation rows, translation, focal length; null when the points cannot give one. */
function dltStart(pairs: readonly PointPair[], centred: readonly (readonly [number, number])[]): { r: Mat3; t: Vec3; f: number } | null {
  const n = pairs.length;
  const mean = [0, 1, 2].map((a) => pairs.reduce((sum, p) => sum + sample(p.model, a), 0) / n);
  const spread =
    pairs.reduce(
      (sum, p) => sum + Math.hypot(p.model[0] - sample(mean, 0), p.model[1] - sample(mean, 1), p.model[2] - sample(mean, 2)),
      0,
    ) / n;
  const centroid = [0, 1].map((a) => centred.reduce((sum, p) => sum + sample(p, a), 0) / n);
  const [cx, cy] = [sample(centroid, 0), sample(centroid, 1)];
  const flat = centred.reduce((sum, p) => sum + Math.hypot(p[0] - cx, p[1] - cy), 0) / n;
  if (!(flat > 0)) return null;
  const [so, si] = [Math.sqrt(3) / spread, Math.SQRT2 / flat];
  const rows: number[][] = [];
  pairs.forEach((pair, k) => {
    const X = [0, 1, 2].map((a) => (sample(pair.model, a) - sample(mean, a)) * so).concat(1);
    const [u, v] = [(centredAt(centred, k)[0] - cx) * si, (centredAt(centred, k)[1] - cy) * si];
    rows.push([...X, 0, 0, 0, 0, ...X.map((x) => -u * x)], [0, 0, 0, 0, ...X, ...X.map((x) => -v * x)]);
  });
  const gram: Matrix = Array.from({ length: 12 }, (_, i) =>
    Array.from({ length: 12 }, (_, j) => rows.reduce((sum, row) => sum + sample(row, i) * sample(row, j), 0)),
  );
  const h = smallestEigenvector(gram);
  // P = Timg^-1 Phat Tobj, Timg = [si 0 -si cx; 0 si -si cy; 0 0 1] (Hartley, centroid-centred), Tobj = [so I, -so mean; 0 1]
  const hat = (i: number, j: number): number =>
    i < 2 ? sample(h, i * 4 + j) / si + sample(centroid, i) * sample(h, 8 + j) : sample(h, 8 + j);
  const p = (i: number, j: number): number =>
    j < 3 ? so * hat(i, j) : hat(i, 3) - so * [0, 1, 2].reduce((sum, a) => sum + hat(i, a) * sample(mean, a), 0);
  const m: Mat3 = [
    [p(0, 0), p(0, 1), p(0, 2)],
    [p(1, 0), p(1, 1), p(1, 2)],
    [p(2, 0), p(2, 1), p(2, 2)],
  ];
  const det = dot(m[0], cross(m[1], m[2]));
  const lambda = Math.sign(det) * hypotOf(m[2]);
  if (!(Math.abs(lambda) > 0)) return null;
  const f = (hypotOf(m[0]) + hypotOf(m[1])) / (2 * Math.abs(lambda));
  const r3 = unit([m[2][0] / lambda, m[2][1] / lambda, m[2][2] / lambda]);
  const r1raw: Vec3 = [m[0][0] / (lambda * f), m[0][1] / (lambda * f), m[0][2] / (lambda * f)];
  const along = dot(r1raw, r3);
  const r1 = unit([r1raw[0] - along * r3[0], r1raw[1] - along * r3[1], r1raw[2] - along * r3[2]]);
  const r2 = cross(r3, r1);
  const t: Vec3 = [p(0, 3) / (lambda * f), p(1, 3) / (lambda * f), p(2, 3) / lambda];
  return [f, ...r1, ...r2, ...r3, ...t].every(Number.isFinite) ? { r: [r1, r2, r3], t, f } : null;
}

/** Residual vector (pixels) of the camera `(r, t, f)`; null when a point is not in front of the camera. */
function reprojection(
  pairs: readonly PointPair[],
  centred: readonly (readonly [number, number])[],
  r: Mat3,
  t: Vec3,
  f: number,
): number[] | null {
  const out: number[] = [];
  for (const [k, pair] of pairs.entries()) {
    const [x, y, z] = [dot(r[0], pair.model) + t[0], dot(r[1], pair.model) + t[1], dot(r[2], pair.model) + t[2]];
    if (!(z > 1e-9)) return null;
    out.push((f * x) / z - centredAt(centred, k)[0], (f * y) / z - centredAt(centred, k)[1]);
  }
  return out;
}

/**
 * Camera fitted to the pairs on a `width` x `height` image.
 * @failure fewer than 6 pairs, a non-finite number, collinear / coplanar / coincident model points, a DLT without a pose, a start with points behind the camera or an LM that cannot start -> PHOTO_CAMERA_INVALID
 */
export function fitCamera(pairs: readonly PointPair[], width: number, height: number): CameraFit {
  if (pairs.length < MIN_PAIRS) return invalid(`${pairs.length} correspondence(s) given, at least ${MIN_PAIRS} are needed`);
  if (!pairs.every((p) => [...p.model, ...p.image].every(Number.isFinite))) return invalid('a correspondence holds a non-finite number');
  const flat = degenerate(pairs.map((p) => p.model));
  if (flat !== null) return invalid(flat);
  const centred = pairs.map((p) => [p.image[0] - width / 2, p.image[1] - height / 2] as const);
  const start = dltStart(pairs, centred);
  if (start === null) return invalid('the correspondences give no camera (the DLT is singular)');
  const pose = (q: readonly number[]): { r: Mat3; t: Vec3; f: number } => ({
    r: multiply(rodrigues([sample(q, 0), sample(q, 1), sample(q, 2)]), start.r),
    t: [sample(q, 3), sample(q, 4), sample(q, 5)],
    f: sample(q, 6),
  });
  const solved = levenbergMarquardt(
    (q) => {
      const { r, t, f } = pose(q);
      return reprojection(pairs, centred, r, t, f);
    },
    [0, 0, 0, ...start.t, start.f],
    {
      lower: [-Infinity, -Infinity, -Infinity, -Infinity, -Infinity, -Infinity, 1],
      upper: [Infinity, Infinity, Infinity, Infinity, Infinity, Infinity, 1e7],
    },
  );
  if (solved.stop === 'invalid_start')
    return invalid('the DLT start puts a point behind the camera (the pairs are inconsistent or mirrored)');
  const { r, t, f } = pose(solved.params);
  // the LM only accepts steps whose residuals exist (every point in front of the camera), so this one does too
  const residual = reprojection(pairs, centred, r, t, f) as number[];
  const centre = (j: number): number => -(sample(r[0], j) * t[0] + sample(r[1], j) * t[1] + sample(r[2], j) * t[2]);
  const position: Vec3 = [centre(0), centre(1), centre(2)];
  return {
    position,
    forward: r[2],
    up: [-r[1][0], -r[1][1], -r[1][2]],
    fovDeg: (2 * Math.atan(height / 2 / f) * 180) / Math.PI,
    focalPx: f,
    reprojectionErrorPx: Math.sqrt(residual.reduce((sum, value) => sum + value * value, 0) / pairs.length),
  };
}
