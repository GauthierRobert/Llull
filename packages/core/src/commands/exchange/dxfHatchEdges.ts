/** Exact region chains (`CurveSegment`) as HATCH boundary edges: lines, circular arcs, elliptic arcs (conjugate quarters turned into principal axes) and Bézier splines. */

import type { CurveSegment } from '../../model/curve';
import type { Vec2 } from '../../model/vectors';
import type { DxfHatchEdge } from '../../lib/dxfHatchPath';
import { arcGeometry, reverseChain } from '../../geometry/curveSegments';

type Chain = ReadonlyArray<CurveSegment<Vec2>>;

const TURN = 2 * Math.PI;

/** An angle in [0, 2π). */
const turn = (angle: number): number => ((angle % TURN) + TURN) % TURN;

const BEZIER_KNOTS = [0, 0, 0, 0, 1, 1, 1, 1] as const;

/** The elliptic arc of the quarter [start, centre, end] (conjugate semi-diameters u, v): principal axes, ratio and the polar start / end angles. */
function ellipseEdge(start: Vec2, center: Vec2, end: Vec2): DxfHatchEdge | null {
  const u: Vec2 = [start[0] - center[0], start[1] - center[1]];
  const v: Vec2 = [end[0] - center[0], end[1] - center[1]];
  // the parameter phi at which P(phi) = u cos phi + v sin phi is longest is the major axis
  const phi = 0.5 * Math.atan2(2 * (u[0] * v[0] + u[1] * v[1]), u[0] * u[0] + u[1] * u[1] - v[0] * v[0] - v[1] * v[1]);
  const [c, s] = [Math.cos(phi), Math.sin(phi)];
  const major: Vec2 = [u[0] * c + v[0] * s, u[1] * c + v[1] * s];
  const minor: Vec2 = [-u[0] * s + v[0] * c, -u[1] * s + v[1] * c];
  const [a, b] = [Math.hypot(major[0], major[1]), Math.hypot(minor[0], minor[1])];
  if (!(a > 0 && b > 0)) return null;
  const ratio = b / a;
  const ccw = major[0] * minor[1] - major[1] * minor[0] > 0;
  // parameters in the (major, minor) frame run from -phi to pi/2 - phi; a clockwise frame mirrors them
  const [from, to] = ccw ? [-phi, Math.PI / 2 - phi] : [phi, phi - Math.PI / 2];
  const polar = (t: number): number => Math.atan2(ratio * Math.sin(t), Math.cos(t));
  return { type: 'ellipse', center, major, ratio, start: turn(polar(from)), end: turn(polar(to)), ccw };
}

function edgeOf(segment: CurveSegment<Vec2>): DxfHatchEdge | null {
  switch (segment.type) {
    case 'line':
      return { type: 'line', a: segment.points[0], b: segment.points[1] };
    case 'arc': {
      const geometry = arcGeometry(...segment.points);
      if (geometry === null) return null;
      const ccw = geometry.normal[2] > 0;
      const start = Math.atan2(geometry.u[1], geometry.u[0]);
      return {
        type: 'arc',
        center: [geometry.center[0], geometry.center[1]],
        radius: geometry.radius,
        start: turn(start),
        end: turn(ccw ? start + geometry.sweep : start - geometry.sweep),
        ccw,
      };
    }
    case 'ellipse':
      return ellipseEdge(...segment.points);
    case 'bezier':
      return { type: 'spline', knots: BEZIER_KNOTS, controls: segment.points };
  }
}

const edgesOf = (chain: Chain): DxfHatchEdge[] | null => {
  const edges = chain.map(edgeOf);
  return edges.every((edge): edge is DxfHatchEdge => edge !== null) ? edges : null;
};

const clockwise = (edges: readonly DxfHatchEdge[]): number =>
  edges.filter((edge) => (edge.type === 'arc' || edge.type === 'ellipse') && !edge.ccw).length;

/**
 * The boundary edges of a closed chain, or null when it has no curved segment (an outline polygon says the same) or a segment is degenerate.
 * Runs in the direction with fewer clockwise arcs (reversing the chain keeps the loop; counter-clockwise edges are the common case in CAD files).
 */
export function hatchEdges(chain: Chain): DxfHatchEdge[] | null {
  if (chain.every((segment) => segment.type === 'line')) return null;
  const forward = edgesOf(chain);
  const backward = edgesOf(reverseChain(chain));
  if (forward === null || backward === null) return forward ?? backward;
  return clockwise(backward) < clockwise(forward) ? backward : forward;
}
