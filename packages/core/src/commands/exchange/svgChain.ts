/** Subpaths in SVG user space → exact `CurveSegment` chains in document space (affine image of lines / Béziers; circular arcs stay arcs). */

import type { CurveSegment } from '../../model/curve';
import type { Vec2 } from '../../model/types';
import { JOINT_TOLERANCE, arcGeometry, mapSegment } from '../../geometry/curveSegments';
import { type Matrix, apply, isSimilarity } from './svgMatrix';
import type { PathSegment, Subpath } from './svgPath';

export interface Chain {
  readonly curves: CurveSegment<Vec2>[];
  readonly closed: boolean;
}

const near = (a: Vec2, b: Vec2): boolean => Math.hypot(a[0] - b[0], a[1] - b[1]) <= JOINT_TOLERANCE;

interface CenterArc {
  readonly center: Vec2;
  readonly rx: number;
  readonly ry: number;
  readonly phi: number;
  readonly theta: number;
  readonly delta: number;
}

/** SVG implementation note F.6.5: end-point → centre parameterisation (radii scaled up when too small). */
function centerArc(from: Vec2, seg: Extract<PathSegment, { type: 'arc' }>): CenterArc | null {
  const phi = (seg.rotation * Math.PI) / 180;
  const [cos, sin] = [Math.cos(phi), Math.sin(phi)];
  const [dx, dy] = [(from[0] - seg.to[0]) / 2, (from[1] - seg.to[1]) / 2];
  const [x1, y1] = [cos * dx + sin * dy, -sin * dx + cos * dy];
  let [rx, ry] = [Math.abs(seg.rx), Math.abs(seg.ry)];
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const denominator = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  const factor =
    denominator === 0 ? 0 : Math.sqrt(Math.max(0, (rx * rx * ry * ry - denominator) / denominator)) * (seg.large === seg.sweep ? -1 : 1);
  const [cxp, cyp] = [(factor * rx * y1) / ry, (-factor * ry * x1) / rx];
  const center: Vec2 = [cos * cxp - sin * cyp + (from[0] + seg.to[0]) / 2, sin * cxp + cos * cyp + (from[1] + seg.to[1]) / 2];
  const theta = Math.atan2((y1 - cyp) / ry, (x1 - cxp) / rx);
  let delta = Math.atan2((-y1 - cyp) / ry, (-x1 - cxp) / rx) - theta;
  if (seg.sweep && delta < 0) delta += 2 * Math.PI;
  if (!seg.sweep && delta > 0) delta -= 2 * Math.PI;
  return Number.isFinite(delta) && Number.isFinite(theta) && Number.isFinite(center[0]) ? { center, rx, ry, phi, theta, delta } : null;
}

const onEllipse = (arc: CenterArc, angle: number): Vec2 => {
  const [x, y] = [arc.rx * Math.cos(angle), arc.ry * Math.sin(angle)];
  const [cos, sin] = [Math.cos(arc.phi), Math.sin(arc.phi)];
  return [arc.center[0] + cos * x - sin * y, arc.center[1] + sin * x + cos * y];
};

const derivative = (arc: CenterArc, angle: number): Vec2 => {
  const [cos, sin] = [Math.cos(arc.phi), Math.sin(arc.phi)];
  const [x, y] = [-arc.rx * Math.sin(angle), arc.ry * Math.cos(angle)];
  return [cos * x - sin * y, sin * x + cos * y];
};

/** One arc as a circular `arc` (similarity transform of a circle), else exact `ellipse` quarters for every whole quarter turn plus one cubic Bézier for a partial remainder. */
function arcSegments(from: Vec2, seg: Extract<PathSegment, { type: 'arc' }>, m: Matrix): CurveSegment<Vec2>[] {
  const arc = seg.rx === 0 || seg.ry === 0 ? null : centerArc(from, seg);
  const end = apply(m, seg.to);
  const start = apply(m, from);
  if (arc === null) return [{ type: 'line', points: [start, end] }];
  if (Math.abs(arc.rx - arc.ry) <= 1e-9 * arc.rx && isSimilarity(m)) {
    const through = apply(m, onEllipse(arc, arc.theta + arc.delta / 2));
    if (arcGeometry(start, through, end) !== null) return [{ type: 'arc', points: [start, through, end] }];
    return [{ type: 'line', points: [start, end] }];
  }
  const quarter = Math.PI / 2;
  const sign = arc.delta < 0 ? -1 : 1;
  const whole = Math.floor(Math.abs(arc.delta) / quarter + 1e-9);
  const rest = arc.delta - sign * whole * quarter;
  const partial = Math.abs(rest) > 1e-9;
  const out: CurveSegment<Vec2>[] = [];
  const centre = apply(m, arc.center);
  let previous = start;
  for (let k = 0; k < whole; k++) {
    const a = arc.theta + sign * quarter * k;
    const to = k === whole - 1 && !partial ? end : apply(m, onEllipse(arc, a + sign * quarter));
    out.push({ type: 'ellipse', points: [previous, centre, to] });
    previous = to;
  }
  if (partial) {
    const [a, b] = [arc.theta + sign * whole * quarter, arc.theta + arc.delta];
    const [p0, p3] = [onEllipse(arc, a), onEllipse(arc, b)];
    const [d0, d3] = [derivative(arc, a), derivative(arc, b)];
    const handle = (4 / 3) * Math.tan(rest / 4);
    const c1 = apply(m, [p0[0] + handle * d0[0], p0[1] + handle * d0[1]]);
    const c2 = apply(m, [p3[0] - handle * d3[0], p3[1] - handle * d3[1]]);
    out.push({ type: 'bezier', points: [previous, c1, c2, end] });
  }
  return out;
}

function segmentCurves(from: Vec2, seg: PathSegment, m: Matrix, cursor: Vec2): CurveSegment<Vec2>[] {
  if (seg.type === 'line') return [{ type: 'line', points: [cursor, apply(m, seg.to)] }];
  if (seg.type === 'cubic') return [{ type: 'bezier', points: [cursor, apply(m, seg.c1), apply(m, seg.c2), apply(m, seg.to)] }];
  return arcSegments(from, seg, m).map((piece, k) => (k === 0 ? mapSegment(piece, (point, i) => (i === 0 ? cursor : point)) : piece));
}

const degenerate = (piece: CurveSegment<Vec2>): boolean => piece.points.every((point) => near(point, piece.points[0] as Vec2));

/**
 * Chain of one subpath under `m`: zero-length pieces dropped, a closed chain ends exactly on its start.
 * @failure no piece left, or a non-finite coordinate -> null
 */
export function subpathChain(sub: Subpath, m: Matrix): Chain | null {
  const curves: CurveSegment<Vec2>[] = [];
  let from = sub.start;
  let cursor = apply(m, sub.start);
  for (const seg of sub.segments) {
    for (const piece of segmentCurves(from, seg, m, cursor)) {
      if (degenerate(piece)) continue;
      curves.push(piece);
      cursor = piece.points[piece.points.length - 1] as Vec2;
    }
    from = seg.to;
  }
  const first = curves[0];
  const last = curves[curves.length - 1];
  if (first === undefined || last === undefined || !curves.every((piece) => piece.points.every((point) => point.every(Number.isFinite))))
    return null;
  const head = first.points[0] as Vec2;
  if (sub.closed && near(last.points[last.points.length - 1] as Vec2, head)) {
    curves[curves.length - 1] = mapSegment(last, (point, i) => (i === last.points.length - 1 ? head : point));
    return { curves, closed: true };
  }
  return { curves, closed: false };
}
