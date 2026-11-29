/** Regions with exact curve chains for HATCH edge-path tests. */
import type { CurveSegment } from '@core/model/curve';
import { type Entity, type Vec2 } from '@core/model/types';
import { sampleProfile } from '@core/geometry/curveSegments';

export type Chain = Array<CurveSegment<Vec2>>;

const line = (a: Vec2, b: Vec2): CurveSegment<Vec2> => ({ type: 'line', points: [a, b] });
const arc = (a: Vec2, through: Vec2, b: Vec2): CurveSegment<Vec2> => ({ type: 'arc', points: [a, through, b] });

/** 20 x 10 plate with corner radius 2, counter-clockwise: 4 lines + 4 quarter arcs. */
export function roundedPlate(): Chain {
  const k = 2 - 2 * Math.SQRT1_2;
  return [
    line([2, 0], [18, 0]),
    arc([18, 0], [20 - k, k], [20, 2]),
    line([20, 2], [20, 8]),
    arc([20, 8], [20 - k, 10 - k], [18, 10]),
    line([18, 10], [2, 10]),
    arc([2, 10], [k, 10 - k], [0, 8]),
    line([0, 8], [0, 2]),
    arc([0, 2], [k, k], [2, 0]),
  ];
}

/** An ellipse of the conjugate semi-diameters `u`, `v` about `c` as 4 exact quarters. */
export function ellipseChain(c: Vec2, u: Vec2, v: Vec2): Chain {
  const at = (s: number, t: number): Vec2 => [c[0] + s * u[0] + t * v[0], c[1] + s * u[1] + t * v[1]];
  const quarter = (a: Vec2, b: Vec2): CurveSegment<Vec2> => ({ type: 'ellipse', points: [a, c, b] });
  return [quarter(at(1, 0), at(0, 1)), quarter(at(0, 1), at(-1, 0)), quarter(at(-1, 0), at(0, -1)), quarter(at(0, -1), at(1, 0))];
}

/** A circle of radius `r` about `c` as 4 cubic Béziers. */
export function bezierCircle(c: Vec2, r: number): Chain {
  const k = 0.5522847498307936 * r;
  const p = (x: number, y: number): Vec2 => [c[0] + x, c[1] + y];
  const piece = (a: Vec2, b: Vec2, d: Vec2, e: Vec2): CurveSegment<Vec2> => ({ type: 'bezier', points: [a, b, d, e] });
  return [
    piece(p(r, 0), p(r, k), p(k, r), p(0, r)),
    piece(p(0, r), p(-k, r), p(-r, k), p(-r, 0)),
    piece(p(-r, 0), p(-r, -k), p(-k, -r), p(0, -r)),
    piece(p(0, -r), p(k, -r), p(r, -k), p(r, 0)),
  ];
}

/** 12 x 4 slab whose top edge dips (clockwise arc), bulges (counter-clockwise) and dips again, drawn counter-clockwise: both traversals keep a clockwise arc. */
export function wavySlab(): Chain {
  return [
    line([0, 0], [12, 0]),
    line([12, 0], [12, 4]),
    arc([12, 4], [10, 2], [8, 4]),
    arc([8, 4], [6, 6], [4, 4]),
    arc([4, 4], [2, 2], [0, 4]),
    line([0, 4], [0, 0]),
  ];
}

/** A closed chain of lines only (a plain rectangle). */
export const squareChain = (size: number): Chain => [
  line([0, 0], [size, 0]),
  line([size, 0], [size, size]),
  line([size, size], [0, size]),
  line([0, size], [0, 0]),
];

/** A region entity of the chains (loops = their tessellation, curves = the chains) with an optional solid or line hatch. */
export function regionOf(
  id: string,
  chains: ReadonlyArray<Chain>,
  hatch: Record<string, unknown> | null,
  extra: Record<string, unknown> = {},
): Entity {
  return {
    id,
    kind: 'region',
    loops: chains.map((chain) => sampleProfile(chain)),
    curves: chains,
    ...(hatch === null ? {} : { hatch }),
    position: [0, 0, 0],
    rotation: [0, 0, 0],
    layerId: 'layer-default',
    color: '#336699',
    ...extra,
  } as unknown as Entity;
}

/** 10 x 10 plate, counter-clockwise: a convex corner arc (r 3) at (0, 0) and a concave quarter (clockwise, centre (10, 10), r 3) at the far corner: area 91. */
export function concavePlate(): Chain {
  const h = 3 * Math.SQRT1_2;
  return [
    line([3, 0], [10, 0]),
    line([10, 0], [10, 7]),
    arc([10, 7], [10 - h, 10 - h], [7, 10]),
    line([7, 10], [0, 10]),
    line([0, 10], [0, 3]),
    arc([0, 3], [3 - h, 3 - h], [3, 0]),
  ];
}

/** As `concavePlate` with the concave corner an elliptic quarter (semi-axes 4 and 3, clockwise): area 100 - 3 pi - 9 (1 - pi / 4). */
export function concaveEllipsePlate(): Chain {
  const h = 3 * Math.SQRT1_2;
  return [
    line([3, 0], [10, 0]),
    line([10, 0], [10, 6]),
    {
      type: 'ellipse',
      points: [
        [10, 6],
        [10, 10],
        [7, 10],
      ],
    },
    line([7, 10], [0, 10]),
    line([0, 10], [0, 3]),
    arc([0, 3], [3 - h, 3 - h], [3, 0]),
  ];
}
