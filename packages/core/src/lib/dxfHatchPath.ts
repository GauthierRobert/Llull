/**
 * HATCH boundary paths (group 91 loops): a polyline path (flag 2) or an edge path of lines (type 1), circular arcs (2), elliptic arcs (3)
 * and B-splines (4), each with the loop flags AutoCAD sets (external 1, derived 4; the polyline bit 2 only on a polyline path).
 * @layer lib
 */

import { toDegrees } from './angle';
import type { Vec2 } from '../model/vectors';

type Group = readonly [code: number, value: string | number];

/** Group 50 / 51 of an arc or ellipse edge: degrees; a clockwise edge stores 360 minus the real angle (AutoCAD convention, as ezdxf reads it). */
const edgeDegrees = (radians: number, ccw: boolean): number => (ccw ? toDegrees(radians) : 360 - toDegrees(radians));

/** Loop flags (group 92): outermost loops are external; every loop is derived from the region's own geometry. */
const EXTERNAL = 1;
const POLYLINE = 2;
const DERIVED = 4;

/**
 * One boundary edge. Angles in radians: for an arc the angles about the centre (real angles here; `edgeDegrees` complements them for a clockwise edge); for an ellipse the polar angles of the end points about the
 * centre (what `import_dxf` and AutoCAD read as the edge's start / end angle). `ccw` false runs clockwise from `start` to `end`.
 */
export type DxfHatchEdge =
  | { readonly type: 'line'; readonly a: Vec2; readonly b: Vec2 }
  | {
      readonly type: 'arc';
      readonly center: Vec2;
      readonly radius: number;
      readonly start: number;
      readonly end: number;
      readonly ccw: boolean;
    }
  | {
      readonly type: 'ellipse';
      readonly center: Vec2;
      /** Semi-major axis vector from the centre. */
      readonly major: Vec2;
      readonly ratio: number;
      readonly start: number;
      readonly end: number;
      readonly ccw: boolean;
    }
  /** Non-rational B-spline of `degree` 3. */
  | { readonly type: 'spline'; readonly knots: readonly number[]; readonly controls: ReadonlyArray<Vec2> };

/** A loop of the boundary: an outline polygon, or the exact chain of edges. `outer` marks loops not inside another one. */
export type DxfHatchLoop = { readonly outer: boolean } & (
  | { readonly points: ReadonlyArray<Vec2> }
  | { readonly edges: ReadonlyArray<DxfHatchEdge> }
);

const pair = (base: number, [x, y]: Vec2): Group[] => [
  [base, x],
  [base + 10, y],
];

function edgeGroups(edge: DxfHatchEdge): Group[] {
  switch (edge.type) {
    case 'line':
      return [[72, 1], ...pair(10, edge.a), ...pair(11, edge.b)];
    case 'arc':
      return [
        [72, 2],
        ...pair(10, edge.center),
        [40, edge.radius],
        [50, edgeDegrees(edge.start, edge.ccw)],
        [51, edgeDegrees(edge.end, edge.ccw)],
        [73, edge.ccw ? 1 : 0],
      ];
    case 'ellipse':
      return [
        [72, 3],
        ...pair(10, edge.center),
        ...pair(11, edge.major),
        [40, edge.ratio],
        [50, edgeDegrees(edge.start, edge.ccw)],
        [51, edgeDegrees(edge.end, edge.ccw)],
        [73, edge.ccw ? 1 : 0],
      ];
    case 'spline':
      return [
        [72, 4],
        [94, 3],
        [73, 0],
        [74, 0],
        [95, edge.knots.length],
        [96, edge.controls.length],
        ...edge.knots.map((knot): Group => [40, knot]),
        ...edge.controls.flatMap((control) => pair(10, control)),
      ];
  }
}

/** Points that bound a loop (outline points, edge ends, arc / ellipse reach): for the file extents. */
export function loopReach(loop: DxfHatchLoop): Vec2[] {
  if ('points' in loop) return [...loop.points];
  return loop.edges.flatMap((edge): Vec2[] => {
    switch (edge.type) {
      case 'line':
        return [edge.a, edge.b];
      case 'arc':
        return [
          [edge.center[0] - edge.radius, edge.center[1] - edge.radius],
          [edge.center[0] + edge.radius, edge.center[1] + edge.radius],
        ];
      case 'ellipse': {
        const reach = Math.hypot(edge.major[0], edge.major[1]);
        return [
          [edge.center[0] - reach, edge.center[1] - reach],
          [edge.center[0] + reach, edge.center[1] + reach],
        ];
      }
      case 'spline':
        return [...edge.controls];
    }
  });
}

/** The groups of one boundary path (from its flag, group 92, to its source-object count, group 97). */
export function loopGroups(loop: DxfHatchLoop): Group[] {
  const flags = (loop.outer ? EXTERNAL : 0) | DERIVED;
  if ('points' in loop)
    return [
      [92, flags | POLYLINE],
      [72, 0],
      [73, 1],
      [93, loop.points.length],
      ...loop.points.flatMap((point) => pair(10, point)),
      [97, 0],
    ];
  return [[92, flags], [93, loop.edges.length], ...loop.edges.flatMap(edgeGroups), [97, 0]];
}
