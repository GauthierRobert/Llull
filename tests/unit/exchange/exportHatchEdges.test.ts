/** export_dxf regions with exact curves: HATCH edge-path boundaries per edge type, loop flags, fallbacks, and the round trip through import_dxf. */
import { describe, expect, it } from 'vitest';
import { type CadDocument, type RegionEntity, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { polygonArea } from '@lib/polygon';
import {
  type Chain,
  concaveEllipsePlate,
  concavePlate,
  bezierCircle,
  ellipseChain,
  regionOf,
  roundedPlate,
  squareChain,
  wavySlab,
} from '../../helpers/regionChains';
import { type Pair, type RawRecord, entitiesOf, first, num } from '../../helpers/dxfRecords';

const SOLID = { pattern: 'solid', angle: 0.5, spacing: 1 };

const docOf = (...regions: ReturnType<typeof regionOf>[]): CadDocument => ({
  ...createEmptyDocument(),
  entities: Object.fromEntries(regions.map((region) => [region.id, region])),
  order: regions.map((region) => region.id),
});

const exportDxf = (doc: CadDocument): string => (execute(doc, 'export_dxf', {}).data as { dxf: string }).dxf;

/** The boundary part of a HATCH record: one entry per path, with its flag and its edges (each the groups from its 72 to the next). */
function paths(hatch: RawRecord): Array<{ flag: number; polyline: boolean; edges: Pair[][] }> {
  const start = hatch.codes.findIndex(([code]) => code === 91);
  const end = hatch.codes.findIndex(([code]) => code === 75);
  const body = hatch.codes.slice(start + 1, end);
  const result: Array<{ flag: number; polyline: boolean; edges: Pair[][] }> = [];
  let edges: Pair[][] | null = null;
  for (const pair of body) {
    if (pair[0] === 92) {
      const flag = Number(pair[1]);
      edges = [];
      result.push({ flag, polyline: (flag & 2) !== 0, edges });
    } else if (pair[0] === 72 && edges !== null && !(result[result.length - 1] as { polyline: boolean }).polyline) edges.push([pair]);
    else if (edges !== null && edges.length > 0 && pair[0] !== 93 && pair[0] !== 97) (edges[edges.length - 1] as Pair[]).push(pair);
  }
  return result;
}

const edgeTypes = (path: { edges: Pair[][] }): number[] => path.edges.map((edge) => Number((edge[0] as Pair)[1]));
const code = (edge: Pair[], c: number): number => Number(edge.find(([k]) => k === c)?.[1]);

const hatchOf = (doc: CadDocument): RawRecord => entitiesOf(exportDxf(doc), 'HATCH')[0] as RawRecord;

describe('HATCH edge paths per edge type', () => {
  it('lines and circular arcs: edge types 1 and 2 with centre, radius, degrees and the counter-clockwise flag', () => {
    const [path] = paths(hatchOf(docOf(regionOf('r', [roundedPlate()], SOLID))));
    expect(path?.polyline).toBe(false);
    expect(edgeTypes(path as { edges: Pair[][] })).toEqual([1, 2, 1, 2, 1, 2, 1, 2]);
    const firstArc = (path?.edges[1] ?? []) as Pair[];
    const [cx, cy, radius, start, end, ccw] = [10, 20, 40, 50, 51, 73].map((c) => code(firstArc, c)) as [
      number,
      number,
      number,
      number,
      number,
      number,
    ];
    expect([cx, cy, radius]).toEqual([18, expect.closeTo(2, 12), expect.closeTo(2, 12)]);
    expect(start).toBeCloseTo(270, 9);
    expect(Math.min(end, 360 - end)).toBeCloseTo(0, 9);
    expect(ccw).toBe(1);
    const line = (path?.edges[0] ?? []) as Pair[];
    expect([10, 20, 11, 21].map((c) => code(line, c))).toEqual([2, 0, 18, 0]);
  });

  it('elliptic arcs: four type-3 edges with the major axis, ratio < 1 and angles that span a quarter', () => {
    const [path] = paths(hatchOf(docOf(regionOf('r', [ellipseChain([10, 10], [6, 0], [0, 3])], SOLID))));
    expect(edgeTypes(path as { edges: Pair[][] })).toEqual([3, 3, 3, 3]);
    for (const edge of path?.edges ?? []) {
      expect([code(edge, 10), code(edge, 20)]).toEqual([10, 10]);
      expect(code(edge, 40)).toBeCloseTo(0.5, 12);
      expect(Math.hypot(code(edge, 11), code(edge, 21))).toBeCloseTo(6, 12);
      expect(code(edge, 73)).toBe(1);
    }
    // quarter parameters 0..90, 90..180, …: polar angles about the centre follow atan2(ratio sin t, cos t)
    const first = (path?.edges[0] ?? []) as Pair[];
    expect([code(first, 50), code(first, 51)].map((degrees) => Math.round(degrees * 1e6) / 1e6)).toEqual([0, 90]);
  });

  it('conjugate (oblique) quarters become principal axes: ratio and major length from the area and the longest diameter', () => {
    const u: [number, number] = [4, 1];
    const v: [number, number] = [-1, 2];
    const [path] = paths(hatchOf(docOf(regionOf('r', [ellipseChain([0, 0], u, v)], SOLID))));
    const area = Math.PI * Math.abs(u[0] * v[1] - u[1] * v[0]);
    for (const edge of path?.edges ?? []) {
      const major = Math.hypot(code(edge, 11), code(edge, 21));
      expect(Math.PI * major * major * code(edge, 40)).toBeCloseTo(area, 9);
      expect(major).toBeGreaterThanOrEqual(Math.hypot(...u) - 1e-9);
    }
  });

  it('Bézier segments: type-4 spline edges of degree 3 with 8 clamped knots and 4 control points', () => {
    const [path] = paths(hatchOf(docOf(regionOf('r', [bezierCircle([0, 0], 5)], SOLID))));
    expect(edgeTypes(path as { edges: Pair[][] })).toEqual([4, 4, 4, 4]);
    const edge = (path?.edges[0] ?? []) as Pair[];
    expect([94, 73, 74, 95, 96].map((c) => code(edge, c))).toEqual([3, 0, 0, 8, 4]);
    expect(edge.filter(([c]) => c === 40).map(([, value]) => Number(value))).toEqual([0, 0, 0, 0, 1, 1, 1, 1]);
    expect(edge.filter(([c]) => c === 10)).toHaveLength(4);
  });

  it('writes a clockwise arc with flag 73 = 0 when both traversals of a loop keep one', () => {
    const [path] = paths(hatchOf(docOf(regionOf('r', [wavySlab()], SOLID))));
    const arcs = (path?.edges ?? []).filter((edge) => Number((edge[0] as Pair)[1]) === 2);
    expect(arcs).toHaveLength(3);
    expect(arcs.filter((arc) => code(arc, 73) === 0)).toHaveLength(1);
    expect(arcs.filter((arc) => code(arc, 73) === 1)).toHaveLength(2);
  });
});

describe('loop flags and fallbacks', () => {
  it('flags the outer loop external + derived (5) and a hole derived (4); a polyline loop adds the polyline bit', () => {
    const doc = docOf(regionOf('r', [roundedPlate(), bezierCircle([10, 5], 2)], SOLID));
    const flags = paths(hatchOf(doc)).map((path) => path.flag);
    expect(flags).toEqual([5, 4]);
    const plain = docOf(
      regionOf('p', [squareChain(10), squareChain(4)], SOLID, {
        loops: [
          [
            [0, 0],
            [10, 0],
            [10, 10],
            [0, 10],
          ],
          [
            [3, 3],
            [7, 3],
            [7, 7],
            [3, 7],
          ],
        ],
      }),
    );
    expect(paths(hatchOf(plain)).map((path) => [path.flag, path.polyline])).toEqual([
      [7, true],
      [6, true],
    ]);
  });

  it('keeps an outline polygon for a loop that has no curved segment, and for a region without `curves`', () => {
    const mixed = docOf(regionOf('m', [roundedPlate(), squareChain(2)], SOLID, {}));
    const [outer, hole] = paths(hatchOf(mixed));
    expect(outer?.polyline).toBe(false);
    expect(hole?.polyline).toBe(true);
    const bare = { ...regionOf('b', [roundedPlate()], SOLID) } as unknown as Record<string, unknown>;
    delete bare['curves'];
    expect(paths(hatchOf(docOf(bare as unknown as ReturnType<typeof regionOf>)))[0]?.polyline).toBe(true);
  });

  it('keeps the polygon for a degenerate chain (collinear arc points) and when curves do not match the loops', () => {
    const collinear: Chain = [
      {
        type: 'arc',
        points: [
          [0, 0],
          [1, 0],
          [2, 0],
        ],
      },
      {
        type: 'line',
        points: [
          [2, 0],
          [0, 5],
        ],
      },
      {
        type: 'line',
        points: [
          [0, 5],
          [0, 0],
        ],
      },
    ];
    const doc = docOf(
      regionOf('d', [collinear], SOLID, {
        loops: [
          [
            [0, 0],
            [2, 0],
            [0, 5],
          ],
        ],
      }),
    );
    expect(paths(hatchOf(doc))[0]?.polyline).toBe(true);
    const mismatched = docOf(regionOf('m', [roundedPlate()], SOLID, { curves: [roundedPlate(), roundedPlate()] }));
    expect(paths(hatchOf(mismatched))[0]?.polyline).toBe(true);
  });

  it('leaves the pattern data untouched (lines at the angle and spacing, SOLID for solid) and exports an unhatched region as polylines', () => {
    const lined = hatchOf(docOf(regionOf('r', [roundedPlate()], { pattern: 'lines', angle: Math.PI / 4, spacing: 2 })));
    expect(first(lined, 2)).toBe('_USER');
    expect([52, 41, 77].map((c) => num(lined, c))).toEqual([45, 2, 0]);
    const solid = hatchOf(docOf(regionOf('r', [roundedPlate()], SOLID)));
    expect(first(solid, 2)).toBe('SOLID');
    const open = exportDxf(docOf(regionOf('u', [roundedPlate()], null)));
    expect(entitiesOf(open, 'HATCH')).toHaveLength(0);
    expect(entitiesOf(open, 'LWPOLYLINE')).toHaveLength(1);
  });

  it('places the chain through the entity position and rotation', () => {
    const placed = regionOf('r', [squareChain(1), ellipseChain([0, 0], [2, 0], [0, 1])].slice(1), SOLID, {
      position: [5, 7, 0],
      rotation: [0, 0, Math.PI / 2],
    });
    const [path] = paths(hatchOf(docOf(placed)));
    const edge = (path?.edges[0] ?? []) as Pair[];
    expect([code(edge, 10), code(edge, 20)]).toEqual([5, 7]);
    expect(code(edge, 11)).toBeCloseTo(0, 12);
    expect(code(edge, 21)).toBeCloseTo(2, 12);
  });
});

describe('clockwise edges store complemented angles (AutoCAD convention)', () => {
  it('writes the concave quarter (real 270 -> 180, clockwise) as 50 = 90, 51 = 180, 73 = 0, and the clockwise ellipse quarter likewise', () => {
    const [plate] = paths(hatchOf(docOf(regionOf('r', [concavePlate()], SOLID))));
    const concave = (plate?.edges ?? []).find((edge) => code(edge, 73) === 0) as Pair[];
    expect([code(concave, 50), code(concave, 51)].map((degrees) => Math.round(degrees * 1e6) / 1e6)).toEqual([90, 180]);
    const [ellipse] = paths(hatchOf(docOf(regionOf('e', [concaveEllipsePlate()], SOLID))));
    const quarter = (ellipse?.edges ?? []).find((edge) => Number((edge[0] as Pair)[1]) === 3) as Pair[];
    expect(code(quarter, 73)).toBe(0);
    expect([code(quarter, 50), code(quarter, 51)].map((degrees) => Math.round(degrees * 1e6) / 1e6)).toEqual([360, 90]);
  });

  it('writes no fit-data count inside a spline edge (AC1015)', () => {
    const [path] = paths(hatchOf(docOf(regionOf('r', [bezierCircle([0, 0], 5)], SOLID))));
    expect((path?.edges[0] ?? []).some(([c]) => c === 97)).toBe(false);
  });
});

describe('round trip through import_dxf (S3b reads the edge paths)', () => {
  const importLoops = (doc: CadDocument): ReadonlyArray<ReadonlyArray<readonly [number, number]>> => {
    const back = execute(createEmptyDocument(), 'import_dxf', { text: exportDxf(doc) }).document;
    const region = Object.values(back.entities).find((entity): entity is RegionEntity => entity.kind === 'region');
    expect(region).toBeDefined();
    return (region as RegionEntity).loops;
  };

  it('arcs: every imported point lies on the exact rounded plate and the area matches', () => {
    const [loop] = importLoops(docOf(regionOf('r', [roundedPlate()], SOLID)));
    expect(Math.abs(polygonArea(loop as never))).toBeCloseTo(200 - (4 - Math.PI) * 4, 1);
    for (const [x, y] of loop ?? []) {
      const nearCorner = (cx: number, cy: number): boolean => Math.abs(Math.hypot(x - cx, y - cy) - 2) < 1e-9;
      const insideCornerBox = (x < 2 || x > 18) && (y < 2 || y > 8);
      const onStraight = [0, 20].some((edge) => Math.abs(x - edge) < 1e-9) || [0, 10].some((edge) => Math.abs(y - edge) < 1e-9);
      expect(insideCornerBox ? nearCorner(x < 2 ? 2 : 18, y < 2 ? 2 : 8) : onStraight).toBe(true);
    }
  });

  it('ellipse quarters, axis-aligned: imported points satisfy the ellipse equation', () => {
    const [loop] = importLoops(docOf(regionOf('r', [ellipseChain([10, 10], [6, 0], [0, 3])], SOLID)));
    for (const [x, y] of loop ?? []) expect(((x - 10) / 6) ** 2 + ((y - 10) / 3) ** 2).toBeCloseTo(1, 9);
    expect(Math.abs(polygonArea(loop as never))).toBeCloseTo(Math.PI * 18, 0);
  });

  it('oblique conjugate quarters (either sense): imported points satisfy the ellipse equation', () => {
    const [u, v] = [
      [4, 1],
      [-1, 2],
    ] as const;
    for (const [a, b] of [
      [u, v],
      [v, u],
    ] as const) {
      const [loop] = importLoops(docOf(regionOf('r', [ellipseChain([3, -2], a, b)], SOLID)));
      const det = u[0] * v[1] - u[1] * v[0];
      for (const [x, y] of loop ?? []) {
        // P = c + s u + t v with s^2 + t^2 = 1: solve for (s, t)
        const [dx, dy] = [x - 3, y + 2];
        const s = (dx * v[1] - dy * v[0]) / det;
        const t = (u[0] * dy - u[1] * dx) / det;
        expect(s * s + t * t).toBeCloseTo(1, 9);
      }
    }
  });

  it('Bézier circle: imported points are within the Bézier-circle error of the circle, area matches', () => {
    const [loop] = importLoops(docOf(regionOf('r', [bezierCircle([0, 0], 5)], SOLID)));
    for (const [x, y] of loop ?? []) expect(Math.abs(Math.hypot(x, y) - 5)).toBeLessThan(5 * 3e-4);
    expect(Math.abs(polygonArea(loop as never))).toBeCloseTo(Math.PI * 25, 0);
  });

  it('clockwise arcs: the dips stay dips (area of the wavy slab equals its exact tessellation)', () => {
    const slab = regionOf('r', [wavySlab()], SOLID);
    const [loop] = importLoops(docOf(slab));
    const exact = Math.abs(polygonArea((slab as RegionEntity).loops[0] as never));
    expect(Math.abs(polygonArea(loop as never))).toBeCloseTo(exact, 0);
    expect(Math.abs(polygonArea(loop as never))).toBeLessThan(12 * 4 + 1);
    expect((loop ?? []).some(([, y]) => y < 3)).toBe(true);
  });

  it('holes: a curved hole inside a curved outline stays a hole', () => {
    const loops = importLoops(docOf(regionOf('r', [roundedPlate(), bezierCircle([10, 5], 2)], SOLID)));
    expect(loops).toHaveLength(2);
    const [outer, hole] = loops.map((loop) => Math.abs(polygonArea(loop as never)));
    expect(outer).toBeGreaterThan(hole as number);
    expect(hole).toBeCloseTo(Math.PI * 4, 0);
  });

  it('concave plates (clockwise arc and ellipse quarter) keep their exact areas', () => {
    const [arcPlate] = importLoops(docOf(regionOf('r', [concavePlate()], SOLID)));
    expect(Math.abs(polygonArea(arcPlate as never))).toBeCloseTo(91, 1);
    const [ellipsePlate] = importLoops(docOf(regionOf('r', [concaveEllipsePlate()], SOLID)));
    expect(Math.abs(polygonArea(ellipsePlate as never))).toBeCloseTo(100 - 3 * Math.PI - 9 * (1 - Math.PI / 4), 1);
  });

  it('reads a hand-written AutoCAD clockwise edge (50 = 90, 51 = 180, 73 = 0, centre (10, 10), r 3) as the arc from 270 to 180 degrees', () => {
    const g = (...flat: Array<string | number>): string => flat.join('\n') + '\n';
    const text =
      g(0, 'SECTION', 2, 'ENTITIES', 0, 'HATCH', 8, '0', 10, 0, 20, 0, 30, 0, 2, 'SOLID', 70, 1, 71, 0, 91, 1, 92, 1, 93, 5) +
      g(72, 1, 10, 0, 20, 0, 11, 10, 21, 0, 72, 1, 10, 10, 20, 0, 11, 10, 21, 7) +
      g(72, 2, 10, 10, 20, 10, 40, 3, 50, 90, 51, 180, 73, 0) +
      g(72, 1, 10, 7, 20, 10, 11, 0, 21, 10, 72, 1, 10, 0, 20, 10, 11, 0, 21, 0) +
      g(97, 0, 75, 0, 76, 1, 98, 0, 0, 'ENDSEC', 0, 'EOF');
    const back = execute(createEmptyDocument(), 'import_dxf', { text }).document;
    const region = Object.values(back.entities).find((entity): entity is RegionEntity => entity.kind === 'region') as RegionEntity;
    expect(Math.abs(polygonArea(region.loops[0] as never))).toBeCloseTo(100 - (9 * Math.PI) / 4, 1);
    expect(
      region.loops[0]?.some(([x, y]) => Math.abs(Math.hypot((x as number) - 10, (y as number) - 10) - 3) < 1e-9 && (x as number) < 9.9),
    ).toBe(true);
  });
});
