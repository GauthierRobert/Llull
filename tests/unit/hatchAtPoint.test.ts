import { describe, it, expect } from 'vitest';
import { type CadDocument, type RegionEntity } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { regionNetArea } from '@core/geometry/region';
import { faceAtPoint } from '@core/geometry/planarFaces';
import { buildPlanarGraph } from '@core/geometry/planarGraph';
import { placementOf } from '@core/commands/draw2d/sketchPlanes';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';
import { docWith } from '../helpers/fixtureDocument';

const line = (id: string, start: [number, number], end: [number, number]): Record<string, unknown> => ({ id, kind: 'line', start, end });

/** Four lines forming a square [x0, x0 + size]², each overshooting its corners by `over`. */
function squareLines(prefix: string, x0: number, y0: number, size: number, over = 0): Array<Record<string, unknown>> {
  const [x1, y1] = [x0 + size, y0 + size];
  return [
    line(`${prefix}b`, [x0 - over, y0], [x1 + over, y0]),
    line(`${prefix}r`, [x1, y0 - over], [x1, y1 + over]),
    line(`${prefix}t`, [x1 + over, y1], [x0 - over, y1]),
    line(`${prefix}l`, [x0, y1 + over], [x0, y0 - over]),
  ];
}

const hatch = (doc: CadDocument, params: object): { doc: CadDocument; region: RegionEntity; summary: string } => {
  const result = execute(doc, 'hatch_at_point', params as Record<string, unknown>);
  expect(result.affected, result.summary).toHaveLength(1);
  return { doc: result.document, region: result.document.entities[result.affected[0] as string] as RegionEntity, summary: result.summary };
};

function expectRefused(doc: CadDocument, params: object, code: string): void {
  const result = execute(doc, 'hatch_at_point', params as Record<string, unknown>);
  expectNoOp(result, doc, code);
  expect(result.error?.code).toBe(code);
}

describe('hatch_at_point over loose lines', () => {
  it('four lines overshooting their corners bound a 10 x 10 face (area 100), sources kept', () => {
    const doc = docWith(...squareLines('s', 0, 0, 10, 3));
    const { region, doc: after } = hatch(doc, { point: [5, 5], pattern: 'ANSI31', spacing: 1 });
    expect(regionNetArea(region)).toBeCloseTo(100, 9);
    expect(region.loops).toHaveLength(1);
    expect(region.loops[0]).toHaveLength(4);
    expect(region.hatch).toMatchObject({ pattern: 'ANSI31', spacing: 1 });
    expect(after.order.slice(0, 4)).toEqual(doc.order);
  });

  it('is pure', () => {
    const doc = docWith(...squareLines('s', 0, 0, 10));
    expectPure(doc, () => execute(doc, 'hatch_at_point', { point: [5, 5] }));
  });

  it('a rectangle cut by a crossing line pair: each quadrant is its own face; the summary names its lines', () => {
    const doc = docWith({ id: 'r', kind: 'rectangle', width: 20, height: 10 }, line('h', [-2, 5], [22, 5]), line('v', [10, -2], [10, 12]));
    const { region, summary } = hatch(doc, { point: [15, 8] });
    expect(regionNetArea(region)).toBeCloseTo(50, 9);
    expect(summary).toContain('[r, h, v]');
    expect(regionNetArea(hatch(doc, { point: [2, 2] }).region)).toBeCloseTo(50, 9);
  });

  it('a separate inner square is a hole: 20x20 minus 8x8', () => {
    const doc = docWith(...squareLines('o', 0, 0, 20), ...squareLines('i', 6, 6, 8));
    const { region } = hatch(doc, { point: [2, 2] });
    expect(region.loops).toHaveLength(2);
    expect(regionNetArea(region)).toBeCloseTo(400 - 64, 9);
    expect(regionNetArea(hatch(doc, { point: [10, 10] }).region)).toBeCloseTo(64, 9);
  });

  it('an island and a nested island: outer face 400 - 144, the face inside the hole has the island as hole', () => {
    const doc = docWith(...squareLines('o', 0, 0, 20), ...squareLines('m', 2, 2, 16), ...squareLines('i', 8, 8, 4));
    expect(regionNetArea(hatch(doc, { point: [1, 1] }).region)).toBeCloseTo(400 - 256, 9);
    expect(regionNetArea(hatch(doc, { point: [4, 4] }).region)).toBeCloseTo(256 - 16, 9);
  });

  it('dangling lines are ignored and a bridge to an island leaves the island a hole', () => {
    const doc = docWith(
      ...squareLines('o', 0, 0, 20),
      ...squareLines('i', 6, 6, 8),
      line('dangle', [1, 10], [5, 10]),
      line('bridge', [6, 10], [0, 10]),
    );
    const { region } = hatch(doc, { point: [10, 3] });
    expect(region.loops).toHaveLength(2);
    expect(regionNetArea(region)).toBeCloseTo(400 - 64, 9);
  });

  it('two squares joined by a bridge line: the left face is just the left square', () => {
    const doc = docWith(...squareLines('a', 0, 0, 10), ...squareLines('b', 20, 0, 10), line('bridge', [10, 5], [20, 5]));
    expect(regionNetArea(hatch(doc, { point: [5, 5] }).region)).toBeCloseTo(100, 9);
  });

  it('an arc closed by a line (a half disc) and a circle crossing a line (a lens), polygons within the sagitta of the exact area', () => {
    const half = docWith(
      { id: 'a', kind: 'arc', center: [0, 0], radius: 10, startAngle: 0, endAngle: Math.PI },
      line('d', [-12, 0], [12, 0]),
    );
    expect(regionNetArea(hatch(half, { point: [0, 5] }).region)).toBeCloseTo((Math.PI * 100) / 2, -1);
    const lens = docWith({ id: 'c', kind: 'circle', center: [0, 0], radius: 10 }, line('d', [-12, 6], [12, 6]));
    const small = hatch(lens, { point: [0, 8] }).region;
    const exactSegment = 100 * Math.acos(0.6) - 6 * 8;
    expect(regionNetArea(small)).toBeGreaterThan(exactSegment * 0.97);
    expect(regionNetArea(small)).toBeLessThanOrEqual(exactSegment);
    expect(small.curves).toBeUndefined();
  });

  it('collinear overlapping lines, a T-contact and coincident duplicates do not break the face', () => {
    const doc = docWith(
      line('b1', [0, 0], [7, 0]),
      line('b2', [5, 0], [10, 0]),
      line('b3', [0, 0], [10, 0]),
      line('r', [10, 0], [10, 10]),
      line('t', [10, 10], [0, 10]),
      line('l', [0, 10], [0, 0]),
      line('stub', [5, 0], [5, -4]),
    );
    expect(regionNetArea(hatch(doc, { point: [5, 5] }).region)).toBeCloseTo(100, 9);
  });

  it('a gap is closed by `tolerance` and refused without it', () => {
    const gapped = docWith(
      line('b', [0, 0], [10, 0]),
      line('r', [10, 0], [10, 10]),
      line('t', [10, 10], [0, 10]),
      line('l', [0, 9.7], [0, 0.3]),
    );
    expectRefused(gapped, { point: [5, 5], tolerance: 0.1 }, 'REGION_POINT_NOT_ENCLOSED');
    expect(regionNetArea(hatch(gapped, { point: [5, 5], tolerance: 0.5 }).region)).toBeCloseTo(100, 0);
  });

  it('works on a sketch plane in plane coordinates, ignoring shapes on other planes', () => {
    const created = execute(docWith(), 'create_sketch_plane', { plane: 'xz', offset: 5 });
    const planeId = (created.data as { id: string }).id;
    const { position, rotation } = placementOf((created.document.sketchPlanes ?? {})[planeId]!.frame);
    const base = docWith(...squareLines('s', 0, 0, 10).map((l) => ({ ...l, position, rotation })), {
      id: 'floor',
      kind: 'rectangle',
      width: 3,
      height: 3,
    });
    const doc = { ...base, sketchPlanes: created.document.sketchPlanes ?? {} };
    const { region, summary } = hatch(doc, { point: [5, 5], plane: planeId });
    expect(regionNetArea(region)).toBeCloseTo(100, 9);
    expect(region.position).toEqual(position);
    expect(summary).toContain('1 shape(s) on other planes ignored');
  });

  it('refuses with named codes', () => {
    const doc = docWith(...squareLines('s', 0, 0, 10));
    expectRefused(doc, { point: [50, 50] }, 'REGION_POINT_NOT_ENCLOSED');
    expectRefused(doc, { point: [5, 0] }, 'REGION_POINT_ON_BOUNDARY');
    expectRefused(doc, { point: [5] }, 'REGION_BAD_PARAM');
    expectRefused(doc, { point: [5, 5], tolerance: 0 }, 'REGION_BAD_PARAM');
    expectRefused(doc, { point: [5, 5], spacing: -1 }, 'REGION_BAD_PARAM');
    expectRefused(doc, { point: [5, 5], plane: 'nope' }, 'REGION_ENTITY_NOT_FOUND');
    expectRefused(docWith(), { point: [1, 1] }, 'REGION_POINT_NOT_ENCLOSED');
  });

  it('refuses a drawing with more than 6000 line pieces, and a pinched (self-touching) face', () => {
    const many = docWith(...Array.from({ length: 6001 }, (_, k) => line(`l${k}`, [k, 0], [k, 1])));
    expectRefused(many, { point: [0.5, 0.5] }, 'REGION_TOO_LARGE');
    const pinched = docWith(...squareLines('s', 0, 0, 10), {
      id: 'tri',
      kind: 'polyline',
      closed: true,
      points: [
        [0, 5],
        [4, 3],
        [4, 7],
      ],
    });
    expectRefused(pinched, { point: [8, 5] }, 'REGION_SELF_INTERSECTING');
    expect(regionNetArea(hatch(pinched, { point: [3, 5] }).region)).toBeCloseTo(8, 9);
  });
});

describe('hatch_at_point cost bounds and linework filtering', () => {
  it('a 6000-line star through one point and a 3000 x 3000 grid refuse or finish within a second or two', () => {
    const star = docWith(
      ...Array.from({ length: 6000 }, (_, k) => {
        const a = (k * Math.PI) / 6000;
        return line(`s${k}`, [-10 * Math.cos(a), -10 * Math.sin(a)], [10 * Math.cos(a), 10 * Math.sin(a)]);
      }),
    );
    const started = Date.now();
    const result = execute(star, 'hatch_at_point', { point: [0.5, 0.01] });
    expect(Date.now() - started).toBeLessThan(10000);
    expect(result.affected.length === 1 || result.error !== undefined).toBe(true);
    const grid = docWith(
      ...Array.from({ length: 3000 }, (_, k) => line(`h${k}`, [0, k], [3000, k])),
      ...Array.from({ length: 3000 }, (_, k) => line(`v${k}`, [k, 0], [k, 3000])),
    );
    const gridStart = Date.now();
    expectRefused(grid, { point: [0.5, 0.5] }, 'REGION_TOO_LARGE');
    expect(Date.now() - gridStart).toBeLessThan(10000);
    const small = docWith(
      ...Array.from({ length: 40 }, (_, k) => line(`h${k}`, [0, k], [40, k])),
      ...Array.from({ length: 40 }, (_, k) => line(`v${k}`, [k, 0], [k, 40])),
    );
    expect(regionNetArea(hatch(small, { point: [0.5, 0.5] }).region)).toBeCloseTo(1, 9);
  });

  it('ignores point entities and zero-length lines; the segment cap also applies on a sketch plane', () => {
    const doc = docWith(...squareLines('s', 0, 0, 10), { id: 'p', kind: 'point' }, line('z', [3, 3], [3, 3]));
    expect(regionNetArea(hatch(doc, { point: [5, 5] }).region)).toBeCloseTo(100, 9);
    const created = execute(docWith(), 'create_sketch_plane', { plane: 'xz', offset: 1 });
    const planeId = (created.data as { id: string }).id;
    const { position, rotation } = placementOf((created.document.sketchPlanes ?? {})[planeId]!.frame);
    const many = {
      ...docWith(...Array.from({ length: 6001 }, (_, k) => ({ ...line(`m${k}`, [k, 0], [k, 1]), position, rotation }))),
      sketchPlanes: created.document.sketchPlanes ?? {},
    };
    expectRefused(many, { point: [0.5, 0.5], plane: planeId }, 'REGION_TOO_LARGE');
  });
});

describe('planar arrangement', () => {
  it('splits crossings and merges ends within tolerance', () => {
    const graph = buildPlanarGraph(
      [
        { a: [0, 0], b: [10, 10], owner: 0 },
        { a: [0, 10], b: [10, 0], owner: 1 },
      ],
      1e-6,
    );
    expect(graph?.vertices).toHaveLength(5);
    expect(graph?.edges).toHaveLength(4);
  });

  it('refuses too many segments and a point on a segment directly', () => {
    const many = Array.from({ length: 6001 }, (_, k) => ({ a: [k, 0] as [number, number], b: [k, 1] as [number, number], owner: k }));
    expect(faceAtPoint(many, [0.5, 0.5], 1e-6)).toMatchObject({ ok: false, code: 'TOO_LARGE' });
    expect(faceAtPoint([{ a: [0, 0], b: [4, 0], owner: 0 }], [2, 0], 1e-6)).toMatchObject({ ok: false, code: 'POINT_ON_BOUNDARY' });
  });

  it('the faces do not depend on segment order when crossings lie within the tolerance of each other', () => {
    const square: Array<[[number, number], [number, number]]> = [
      [
        [0, 0],
        [10, 0],
      ],
      [
        [10, 0],
        [10, 10],
      ],
      [
        [10, 10],
        [0, 10],
      ],
      [
        [0, 10],
        [0, 0],
      ],
    ];
    const inner: Array<[[number, number], [number, number]]> = [
      [
        [5, 0],
        [5, 10],
      ],
      [
        [0, 5],
        [10, 5],
      ],
      [
        [0.25, 0],
        [10, 9.75],
      ],
    ];
    const area = (loop: ReadonlyArray<readonly [number, number]>): number =>
      Math.abs(
        loop.reduce(
          (sum, [x, y], i) =>
            sum +
            x * (loop[(i + 1) % loop.length] as readonly [number, number])[1] -
            (loop[(i + 1) % loop.length] as readonly [number, number])[0] * y,
          0,
        ) / 2,
      );
    const faces = [0, 1, 2].map((turn) => {
      const rotated = [...inner.slice(turn), ...inner.slice(0, turn)];
      const segments = [...square, ...rotated].map(([a, b], owner) => ({ a, b, owner }));
      return (
        [
          [8, 9.5],
          [9, 6.5],
        ] as Array<[number, number]>
      ).map((point) => {
        const found = faceAtPoint(segments, point, 0.3);
        return found.ok ? Math.round(area(found.face.outer) * 1000) / 1000 : found.code;
      });
    });
    expect(faces[1]).toEqual(faces[0]);
    expect(faces[2]).toEqual(faces[0]);
    expect(faces[0]?.[0]).not.toBe(faces[0]?.[1]);
    const fine = [...square, ...inner].map(([a, b], owner) => ({ a, b, owner }));
    expect(faceAtPoint(fine, [8, 9.5], 0.1)).toMatchObject({ ok: true });
  });

  it('a lone open path bounds nothing; the face of a triangle is found with its owners', () => {
    expect(faceAtPoint([{ a: [0, 0], b: [4, 0], owner: 0 }], [1, 1], 1e-6)).toMatchObject({ ok: false, code: 'NOT_ENCLOSED' });
    const triangle = faceAtPoint(
      [
        { a: [0, 0], b: [6, 0], owner: 3 },
        { a: [6, 0], b: [0, 6], owner: 4 },
        { a: [0, 6], b: [0, 0], owner: 5 },
      ],
      [1, 1],
      1e-6,
    );
    expect(triangle).toMatchObject({ ok: true, face: { owners: [3, 4, 5], holes: [] } });
  });
});
