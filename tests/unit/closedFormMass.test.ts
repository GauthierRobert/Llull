/**
 * Audit 2026-12-24 (C-13 and P2): volume, centroid and inertia of curved solids against textbook closed forms, never against the display mesh.
 * Formulas: cylinder / annulus m(R²+r²)/2, cone 3mr²/10 and 3m(4r²+h²)/80, torus m(R²+3a²/4), half cylinder centroid 4r/3π, ellipse πab.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import { data, ok } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';

type Row = [number, number, number];
interface Mass {
  volume: number;
  area?: number;
  method: string;
  centroid: Row;
  inertia: { atCentroid: [Row, Row, Row] };
  reviewRequired: { value: boolean; reasons: string[] };
}
type Step = [command: string, params: Record<string, unknown>];

/** Runs the steps ('$0', '$1' ... = first entity of that step) and measures the entity of the last one. */
function measured(...steps: Step[]): { mass: Mass; summary: string; doc: CadDocument; id: string } {
  let doc = createEmptyDocument();
  const ids: string[] = [];
  const resolve = (value: unknown): unknown =>
    typeof value === 'string' && /^\$\d+$/.test(value) ? ids[Number(value.slice(1))] : Array.isArray(value) ? value.map(resolve) : value;
  for (const [command, params] of steps) {
    const result = ok(doc, command, Object.fromEntries(Object.entries(params).map(([key, value]) => [key, resolve(value)])));
    doc = result.document;
    ids.push(result.affected[0] ?? '');
  }
  const id = ids[ids.length - 1] ?? '';
  return {
    mass: data<Mass>(doc, 'mass_properties', { entityId: id }),
    summary: execute(doc, 'mass_properties', { entityId: id }).summary,
    doc,
    id,
  };
}
const relative = (actual: number, expected: number): number => Math.abs(actual / expected - 1);
const diagonal = (mass: Mass): Row => [mass.inertia.atCentroid[0][0], mass.inertia.atCentroid[1][1], mass.inertia.atCentroid[2][2]];
const expectDiagonal = (mass: Mass, expected: Row, tolerance = 1e-9): void =>
  diagonal(mass).forEach((value, i) => expect(relative(value, expected[i] as number)).toBeLessThan(tolerance));

/** Simpson's rule, independent of the Gauss rules of the code. */
function simpson(f: (x: number) => number, a: number, b: number, n = 20_000): number {
  const h = (b - a) / n;
  let sum = f(a) + f(b);
  for (let i = 1; i < n; i++) sum += (i % 2 === 0 ? 2 : 4) * f(a + i * h);
  return (sum * h) / 3;
}

const HALF_DISC: Step[] = [
  ['draw_arc', { center: [0, 0], radius: 50, startAngle: 0, endAngle: Math.PI }],
  [
    'draw_polyline',
    {
      points: [
        [-50, 0],
        [50, 0],
      ],
    },
  ],
];

describe('extrusion of a curved sketch (C-13)', () => {
  it('a circle of radius 50 by 10 is 78 540 mm³ (not 78 036), with the inertia and area of the cylinder', () => {
    const { mass, doc, id } = measured(['draw_arc', { center: [0, 0], radius: 50 }], ['extrude_profile', { id: '$0', depth: 10 }]);
    const volume = Math.PI * 50 * 50 * 10;
    expect(relative(mass.volume, volume)).toBeLessThan(1e-12);
    expect(mass.method).toBe('closed-form');
    expect(mass.reviewRequired.reasons).not.toContain('method_mesh');
    const transverse = (volume * (3 * 2500 + 100)) / 12;
    expectDiagonal(mass, [transverse, transverse, volume * 1250]);
    expect(mass.centroid[2]).toBeCloseTo(5, 10);
    expect(relative(mass.area as number, 2 * Math.PI * 50 * 60)).toBeLessThan(1e-12);
    expectPure(doc, () => execute(doc, 'mass_properties', { entityId: id }));
  });

  it('an arc closed by a line: half the volume, centroid 4r / 3π off the chord, wherever the sketch is and however the solid is turned', () => {
    const { mass } = measured(...HALF_DISC, ['extrude_profile', { ids: ['$0', '$1'], depth: 10 }]);
    const volume = (Math.PI * 2500 * 10) / 2;
    const offset = (4 * 50) / (3 * Math.PI);
    expect(relative(mass.volume, volume)).toBeLessThan(1e-12);
    expect(mass.centroid[1]).toBeCloseTo(offset, 9);
    const [ix, iy, iz] = [625 - offset ** 2 + 100 / 12, 625 + 100 / 12, 1250 - offset ** 2].map((k) => k * volume) as Row;
    expectDiagonal(mass, [ix, iy, iz]);
    // axis x: the extrusion direction, so Izz of the prism becomes Ixx
    const turned = measured(...HALF_DISC, [
      'extrude_profile',
      { ids: ['$0', '$1'], depth: 10, axis: [1, 0, 0], position: [1e4, -2e4, 5e3] },
    ]).mass;
    expect(relative(diagonal(turned)[0], iz)).toBeLessThan(1e-9);
    expect(turned.centroid[0]).toBeCloseTo(1e4 + 5, 6);
  });

  it('an ellipse is πab in 2D (region) and 3D (extrusion): no Bézier approximation, 0.028 % too large', () => {
    const ellipse: Step = ['draw_ellipse', { center: [3, 4], radiusX: 40, radiusY: 25 }];
    const { mass } = measured(ellipse, ['extrude_profile', { id: '$0', depth: 2 }]);
    const area = Math.PI * 40 * 25;
    expect(relative(mass.volume, 2 * area)).toBeLessThan(1e-12);
    expectDiagonal(mass, [2 * area * (625 / 4 + 4 / 12), 2 * area * (400 + 4 / 12), 2 * area * (400 + 625 / 4)]);
    const drawn = ok(createEmptyDocument(), ...ellipse);
    const region = ok(drawn.document, 'hatch_region', { ids: drawn.affected });
    const measuredArea = data<{ area: number }>(region.document, 'measure_area', { entityId: region.affected[0] });
    expect(relative(measuredArea.area, area)).toBeLessThan(1e-12);
  });
});

describe('cone, torus and revolution inertia is closed form, not that of the display triangles', () => {
  it('cone', () => {
    const { mass } = measured(['add_cone', { radius: 30, height: 80, position: [5, 6, 7] }]);
    const volume = Math.PI * 900 * (80 / 3);
    const transverse = (3 / 80) * volume * (4 * 900 + 6400);
    expectDiagonal(mass, [transverse, transverse, 0.3 * volume * 900]);
    expect(mass.centroid[2]).toBeCloseTo(27, 10);
    expect(mass.reviewRequired.reasons).not.toContain('method_mesh');
  });

  it('torus', () => {
    const { mass } = measured(['add_torus', { ringRadius: 50, tubeRadius: 12 }]);
    const volume = 2 * Math.PI ** 2 * 50 * 144;
    const transverse = volume * (1250 + (5 / 8) * 144);
    expectDiagonal(mass, [transverse, transverse, volume * (2500 + 0.75 * 144)]);
  });

  it('a spindle torus (tube wider than the ring) counts the overlap once', () => {
    const [ring, tube] = [5, 10];
    const { mass, summary } = measured(['add_torus', { ringRadius: ring, tubeRadius: tube }]);
    // annulus (or disc, where the tube reaches over the axis) at height z
    const section = (z: number): number => {
      const w = Math.sqrt(tube ** 2 - z ** 2);
      return Math.PI * ((ring + w) ** 2 - Math.max(ring - w, 0) ** 2);
    };
    expect(relative(mass.volume, simpson(section, -tube, tube))).toBeLessThan(1e-4);
    expect(summary).toContain('approximation');
  });

  it.each(['x', 'y', 'z'])('a tube revolved about %s with 8 display segments', (axis) => {
    const profile = [
      [20, 0],
      [30, 0],
      [30, 40],
      [20, 40],
    ];
    const { mass } = measured(['revolve_profile', { profile, axis, segments: 8 }]);
    const volume = Math.PI * 500 * 40;
    const [polar, transverse] = [(volume * 1300) / 2, (volume * (3 * 1300 + 1600)) / 12];
    expect(relative(mass.volume, volume)).toBeLessThan(1e-12);
    expectDiagonal(mass, ['x', 'y', 'z'].map((name) => (name === axis ? polar : transverse)) as Row);
    expect(mass.centroid[['x', 'y', 'z'].indexOf(axis)]).toBeCloseTo(20, 10);
  });

  it('a quarter turn of a disc: centroid 4√2 r / 3π from the axis on the bisector, products of inertia included', () => {
    const { mass } = measured([
      'revolve_profile',
      {
        profile: [
          [0, 0],
          [10, 0],
          [10, 4],
          [0, 4],
        ],
        angle: Math.PI / 2,
      },
    ]);
    const [volume, c] = [(Math.PI * 100 * 4) / 4, 40 / (3 * Math.PI)];
    expect(mass.centroid[0]).toBeCloseTo(c, 10);
    expect(mass.centroid[1]).toBeCloseTo(c, 10);
    // ∫xy over the quarter disc = r⁴ / 8
    expect(mass.inertia.atCentroid[0][1]).toBeCloseTo(-(10 ** 4 / 8) * 4 + volume * c * c, 6);
    expect(relative(mass.inertia.atCentroid[2][2], volume * (50 - 2 * c * c))).toBeLessThan(1e-9);
  });

  it('a revolved half circle is the sphere, area included', () => {
    const { mass } = measured(
      ['draw_arc', { center: [0, 0], radius: 10, startAngle: -Math.PI / 2, endAngle: Math.PI / 2 }],
      [
        'draw_polyline',
        {
          points: [
            [0, 10],
            [0, -10],
          ],
        },
      ],
      ['revolve_profile', { profileIds: ['$0', '$1'] }],
    );
    const volume = (4000 * Math.PI) / 3;
    expect(relative(mass.volume, volume)).toBeLessThan(1e-9);
    expectDiagonal(mass, [40 * volume, 40 * volume, 40 * volume]);
    expect(relative(mass.area as number, 400 * Math.PI)).toBeLessThan(1e-9);
  });

  it('a round rod: straight = cylinder, quarter bend = quarter torus', () => {
    const rod = measured([
      'sweep_profile',
      {
        path: [
          [0, 0, 0],
          [0, 0, 100],
        ],
        radius: 5,
      },
    ]).mass;
    const volume = Math.PI * 25 * 100;
    expectDiagonal(rod, [(volume * (75 + 1e4)) / 12, (volume * (75 + 1e4)) / 12, volume * 12.5]);
    const [ring, tube] = [40, 5];
    const bend = measured(
      ['draw_arc', { center: [0, 0], radius: ring, startAngle: 0, endAngle: Math.PI / 2 }],
      ['sweep_profile', { pathId: '$0', radius: tube }],
    ).mass;
    const quarter = (Math.PI ** 2 * ring * tube ** 2) / 2;
    // ∫x dV of the quarter torus = ∬ r² dA = πa²(R² + a²/4) over the section
    const c = (Math.PI * tube ** 2 * (ring ** 2 + tube ** 2 / 4)) / quarter;
    expect(relative(bend.volume, quarter)).toBeLessThan(1e-12);
    expect(bend.centroid[0]).toBeCloseTo(c, 9);
    expect(relative(bend.inertia.atCentroid[2][2], quarter * (ring ** 2 + 0.75 * tube ** 2 - 2 * c * c))).toBeLessThan(1e-9);
  });
});

describe('a revolution whose profile crosses the axis', () => {
  const rectangle = (left: number, right: number): Row[] | number[][] => [
    [left, 0],
    [right, 0],
    [right, 1],
    [left, 1],
  ];

  it.each<[string, number[][], number, number]>([
    ['a centred rectangle is the cylinder, not its bounding box (+27 %)', rectangle(-1, 1), 2 * Math.PI, Math.PI],
    ['an off-centre rectangle is the cylinder of its far side', rectangle(-1, 2), 2 * Math.PI, 4 * Math.PI],
    ['a quarter turn sweeps two opposite wedges', rectangle(-1, 2), Math.PI / 2, (Math.PI / 4) * (4 + 1)],
    ['half a turn of a centred rectangle is the whole cylinder', rectangle(-1, 1), Math.PI, Math.PI],
    ['three quarters of a turn: radius 2 over 270°, radius 1 over the rest', rectangle(-1, 2), 1.5 * Math.PI, Math.PI * (0.75 * 4 + 0.25)],
    ['a profile wholly on the far side is its mirror image', rectangle(-2, -1), 2 * Math.PI, 3 * Math.PI],
  ])('%s', (_, profile, angle, expected) => {
    const { mass, summary } = measured(['revolve_profile', { profile, angle }]);
    expect(relative(mass.volume, expected)).toBeLessThan(1e-12);
    expect(mass.method).toBe('closed-form');
    expect(summary).not.toContain('approximation');
  });

  it('a slanted profile over 250°: volume, centroid and Izz against point sampling of the swept space', () => {
    const profile = [
      [-3, 0],
      [4, 1],
      [1, 5],
    ] as const;
    const angle = (250 / 180) * Math.PI;
    const inside = (x: number, y: number): boolean =>
      profile.every(([x1, y1], i) => {
        const [x2, y2] = profile[(i + 1) % 3] as readonly [number, number];
        return (x2 - x1) * (y - y1) - (y2 - y1) * (x - x1) >= 0;
      });
    const n = 100;
    let [v, vx, vy, vz, vrr] = [0, 0, 0, 0, 0];
    for (let i = 0; i < n; i++)
      for (let j = 0; j < n; j++)
        for (let k = 0; k < 2 * n; k++) {
          const [r, z, phi] = [((i + 0.5) * 4) / n, ((j + 0.5) * 5) / n, ((k + 0.5) * Math.PI) / n];
          const covered = (phi < angle && inside(r, z)) || ((phi + Math.PI) % (2 * Math.PI) < angle && inside(-r, z));
          if (!covered) continue;
          const weight = r * (4 / n) * (5 / n) * (Math.PI / n);
          v += weight;
          vx += weight * r * Math.cos(phi);
          vy += weight * r * Math.sin(phi);
          vz += weight * z;
          vrr += weight * r * r;
        }
    const { mass } = measured(['revolve_profile', { profile, angle }]);
    expect(relative(mass.volume, v)).toBeLessThan(0.005);
    [vx, vy, vz].forEach((moment, i) => expect(Math.abs((mass.centroid[i] as number) - moment / v)).toBeLessThan(0.02));
    const c = mass.centroid;
    expect(relative(mass.inertia.atCentroid[2][2], vrr - v * (c[0] ** 2 + c[1] ** 2))).toBeLessThan(0.01);
  });

  it('a circle centred on the axis is the sphere to 1e-4 and says that it is an approximation', () => {
    const { mass, summary } = measured(['draw_arc', { center: [0, 0], radius: 10 }], ['revolve_profile', { profileIds: ['$0'] }]);
    expect(relative(mass.volume, (4000 * Math.PI) / 3)).toBeLessThan(1e-4);
    expect(summary).toContain('approximation');
    expect(mass.method).toBe('mesh');
  });
});

const centre: Vec3 = [0, 0, 0];
it('a rigidly turned torus keeps its principal moments', () => {
  const flat = measured(['add_torus', { ringRadius: 50, tubeRadius: 12, position: centre }]).mass;
  const turned = measured(['add_torus', { ringRadius: 50, tubeRadius: 12, rotation: [0.4, 1.1, -0.7] }]).mass;
  const trace = (mass: Mass): number => diagonal(mass).reduce((sum, value) => sum + value, 0);
  expect(relative(trace(turned), trace(flat))).toBeLessThan(1e-12);
  expect(Math.abs(turned.inertia.atCentroid[0][1])).toBeGreaterThan(1);
});
