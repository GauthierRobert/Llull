/** Least-squares circle through the deformed nodes of one fibre (PHY-16 M3 FE springback): radius, centre, and the angle the fibre turns through. Pure, any length unit. */

import type { Vec3 } from '@core/model/vectors';

export interface ArcFit {
  /** Centre of the fitted circle in 3D (same unit as the points). */
  readonly centre: Vec3;
  readonly radius: number;
  /** Root-mean-square of |p - centre| - radius over the points (same unit). */
  readonly residualRms: number;
  /** Signed angle the fibre turns through about the centre, first to last point, radians (the sum of the signed steps, so it may exceed pi). */
  readonly angleRad: number;
  readonly points: number;
}

type Vec2 = readonly [number, number];

const GAUSS_NEWTON_ITERATIONS = 20;
/** Relative |det| of the 2x2 normal matrix below which the points are taken as collinear. */
const COLLINEAR = 1e-12;

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const scaled = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

/** Orthonormal [e1, e2] of the plane with unit normal `n` (e1 from the coordinate axis least aligned with n). */
function planeBasis(n: Vec3): readonly [Vec3, Vec3] {
  const seed: Vec3 =
    Math.abs(n[0]) <= Math.abs(n[1]) && Math.abs(n[0]) <= Math.abs(n[2])
      ? [1, 0, 0]
      : Math.abs(n[1]) <= Math.abs(n[2])
        ? [0, 1, 0]
        : [0, 0, 1];
  const raw = cross(n, seed);
  const e1 = scaled(raw, 1 / Math.hypot(raw[0], raw[1], raw[2]));
  return [e1, cross(n, e1)];
}

/** Algebraic (Kasa) circle of centred, scaled points: x^2 + y^2 + D x + E y + F = 0; null when collinear. */
function algebraicCircle(points: readonly Vec2[]): { readonly cx: number; readonly cy: number; readonly radius: number } | null {
  let [sxx, sxy, syy, sxz, syz, sz] = [0, 0, 0, 0, 0, 0];
  for (const [x, y] of points) {
    const z = x * x + y * y;
    sxx += x * x;
    sxy += x * y;
    syy += y * y;
    sxz += x * z;
    syz += y * z;
    sz += z;
  }
  const det = sxx * syy - sxy * sxy;
  if (!(Math.abs(det) > COLLINEAR * sxx * syy)) return null;
  const D = (-sxz * syy + syz * sxy) / det;
  const E = (-syz * sxx + sxz * sxy) / det;
  const F = -sz / points.length;
  const square = (D * D + E * E) / 4 - F;
  return square > 0 ? { cx: -D / 2, cy: -E / 2, radius: Math.sqrt(square) } : null;
}

/** Sum of the squared geometric residuals |p - c| - r. */
const squaredResidual = (points: readonly Vec2[], circle: { cx: number; cy: number; radius: number }): number =>
  points.reduce((sum, [x, y]) => sum + (Math.hypot(x - circle.cx, y - circle.cy) - circle.radius) ** 2, 0);

/** One Gauss-Newton refinement of the geometric residual |p - c| - r; the unchanged circle when the 3x3 system is singular. */
function refine(points: readonly Vec2[], circle: { cx: number; cy: number; radius: number }): { cx: number; cy: number; radius: number } {
  let [a00, a01, a02, a11, a12, a22, b0, b1, b2] = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (const [x, y] of points) {
    const [dx, dy] = [x - circle.cx, y - circle.cy];
    const r = Math.hypot(dx, dy);
    if (!(r > 0)) return circle;
    const [j0, j1] = [-dx / r, -dy / r];
    const residual = r - circle.radius;
    a00 += j0 * j0;
    a01 += j0 * j1;
    a02 -= j0;
    a11 += j1 * j1;
    a12 -= j1;
    a22 += 1;
    b0 -= j0 * residual;
    b1 -= j1 * residual;
    b2 += residual;
  }
  const det = a00 * (a11 * a22 - a12 * a12) - a01 * (a01 * a22 - a12 * a02) + a02 * (a01 * a12 - a11 * a02);
  if (!(Math.abs(det) > 0)) return circle;
  const step0 = (b0 * (a11 * a22 - a12 * a12) - a01 * (b1 * a22 - a12 * b2) + a02 * (b1 * a12 - a11 * b2)) / det;
  const step1 = (a00 * (b1 * a22 - a12 * b2) - b0 * (a01 * a22 - a12 * a02) + a02 * (a01 * b2 - b1 * a02)) / det;
  const step2 = (a00 * (a11 * b2 - b1 * a12) - a01 * (a01 * b2 - b1 * a02) + b0 * (a01 * a12 - a11 * a02)) / det;
  return { cx: circle.cx + step0, cy: circle.cy + step1, radius: circle.radius + step2 };
}

/**
 * Circle through `points` (in order along the fibre) lying near the plane through them with unit-or-not normal `normal`: algebraic fit refined by Gauss-Newton on
 * the geometric residual, then the angle the fibre turns through about the centre. The points are projected on the plane first.
 * @invariant exact (to rounding) for points on a circle; a Gauss-Newton step is kept only when it lowers the squared residual; null for fewer than 3 points, a zero or
 *   non-finite normal / coordinate; 'straight' for collinear points (a fibre with no curvature)
 */
export function fitArc(points: readonly Vec3[], normal: Vec3): ArcFit | 'straight' | null {
  const length = Math.hypot(normal[0], normal[1], normal[2]);
  if (points.length < 3 || !(length > 0) || !Number.isFinite(length) || points.some((p) => !p.every(Number.isFinite))) return null;
  const n = scaled(normal, 1 / length);
  const [e1, e2] = planeBasis(n);
  const mean: Vec3 = [0, 1, 2].map((k) => points.reduce((sum, p) => sum + (p[k] ?? 0), 0) / points.length) as unknown as Vec3;
  const projected = points.map((p): Vec2 => {
    const d: Vec3 = [p[0] - mean[0], p[1] - mean[1], p[2] - mean[2]];
    return [dot(d, e1), dot(d, e2)];
  });
  const scale = Math.sqrt(projected.reduce((sum, [x, y]) => sum + x * x + y * y, 0) / projected.length);
  if (!(scale > 0)) return null;
  const unit = projected.map(([x, y]): Vec2 => [x / scale, y / scale]);
  let circle = algebraicCircle(unit);
  if (circle === null) return 'straight';
  for (let i = 0; i < GAUSS_NEWTON_ITERATIONS; i += 1) {
    const next = refine(unit, circle);
    if (!(squaredResidual(unit, next) < squaredResidual(unit, circle))) break;
    circle = next;
  }
  if (!(circle.radius > 0) || !Number.isFinite(circle.radius)) return null;
  const radius = circle.radius * scale;
  const [cx, cy] = [circle.cx * scale, circle.cy * scale];
  const squares = projected.reduce((sum, [x, y]) => sum + (Math.hypot(x - cx, y - cy) - radius) ** 2, 0);
  let angleRad = 0;
  projected.forEach(([x, y], index) => {
    const previous = projected[index - 1];
    if (previous === undefined) return;
    const [ux, uy, vx, vy] = [previous[0] - cx, previous[1] - cy, x - cx, y - cy];
    angleRad += Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  });
  const centre: Vec3 = [mean[0] + cx * e1[0] + cy * e2[0], mean[1] + cx * e1[1] + cy * e2[1], mean[2] + cx * e1[2] + cy * e2[2]];
  return { centre, radius, residualRms: Math.sqrt(squares / points.length), angleRad, points: points.length };
}
