/** Revolution and sphere tessellation: closed 2-manifold, consistently oriented, outward (positive volume), at poles and for either profile winding. */
import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { revolutionTriangles } from '@core/geometry/revolution';
import { solidTriangles } from '@core/geometry/solidTriangles';
import { createEmptyDocument, type Vec3 } from '@core/model/types';

type Tri = readonly [Vec3, Vec3, Vec3];
type Profile = ReadonlyArray<readonly [number, number]>;

const key = (v: Vec3): string => v.map((c) => Math.round(c * 1e6) + 0).join(',');

/** Edge-use statistics of a triangle soup welded at 1e-6. */
function analyse(tris: readonly Tri[]): { degenerate: number; badEdges: number; unpaired: number; volume: number } {
  const directed = new Map<string, number>();
  let degenerate = 0;
  let volume = 0;
  for (const [a, b, c] of tris) {
    const ids = [key(a), key(b), key(c)];
    if (new Set(ids).size < 3) degenerate++;
    ids.forEach((id, i) => {
      const edge = `${id}>${ids[(i + 1) % 3]}`;
      directed.set(edge, (directed.get(edge) ?? 0) + 1);
    });
    volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
  }
  let badEdges = 0;
  let unpaired = 0;
  for (const [edge, uses] of directed) {
    const [from, to] = edge.split('>');
    if (uses !== 1) badEdges++;
    if (directed.get(`${to}>${from}`) !== 1) unpaired++;
  }
  return { degenerate, badEdges, unpaired, volume };
}

const closed = (tris: readonly Tri[]): void => {
  const { degenerate, badEdges, unpaired } = analyse(tris);
  expect({ degenerate, badEdges, unpaired }).toEqual({ degenerate: 0, badEdges: 0, unpaired: 0 });
};

const full = 2 * Math.PI;
const segments = 48;
const cw = (profile: Profile): Profile => [...profile].reverse();

// (radial, axial), clockwise: a cylinder r=2, h=5 touching the axis at both ends; cone r=3,h=4 touching at one end.
const cylinderProfile: Profile = [
  [0, 0],
  [0, 5],
  [2, 5],
  [2, 0],
];
const coneProfile: Profile = [
  [0, 4],
  [3, 0],
  [0, 0],
];
const annulusProfile: Profile = [
  [1, 0],
  [1, 2],
  [3, 2],
  [3, 0],
];

describe('revolution tessellation is a closed, outward 2-manifold', () => {
  const cases: Array<[string, Profile, number, number]> = [
    ['both ends on the axis', cylinderProfile, full, Math.PI * 4 * 5],
    ['one end on the axis', coneProfile, full, (Math.PI * 9 * 4) / 3],
    ['off-axis ring (no pole)', annulusProfile, full, Math.PI * (9 - 1) * 2],
  ];
  for (const [name, profile, angle, volume] of cases)
    for (const [winding, oriented] of [
      ['one winding', profile],
      ['the other winding', cw(profile)],
    ] as const)
      it(`${name}, ${winding}`, () => {
        const tris = revolutionTriangles(oriented, [0, 0, 1], angle, segments);
        closed(tris);
        const polygonVolume = analyse(tris).volume;
        expect(polygonVolume).toBeGreaterThan(0);
        expect(polygonVolume / volume).toBeGreaterThan(0.98);
        expect(polygonVolume / volume).toBeLessThanOrEqual(1.0001);
      });

  it('a partial-angle revolve touching the axis is closed by its two caps', () => {
    for (const profile of [cylinderProfile, cw(cylinderProfile)]) {
      const tris = revolutionTriangles(profile, [0, 0, 1], Math.PI * 1.5, segments);
      closed(tris);
      const { volume } = analyse(tris);
      expect(volume / (Math.PI * 4 * 5 * 0.75)).toBeGreaterThan(0.98);
    }
  });

  it('is outward about every world axis, full and partial (the Y frame is right-handed)', () => {
    const axes: Vec3[] = [
      [1, 0, 0],
      [0, 1, 0],
      [0, 0, 1],
      [0, -1, 0],
    ];
    for (const axis of axes)
      for (const [angle, share] of [
        [full, 1],
        [Math.PI, 0.5],
      ] as const)
        for (const profile of [annulusProfile, cw(annulusProfile)]) {
          const tris = revolutionTriangles(profile, axis, angle, segments);
          closed(tris);
          const ratio = analyse(tris).volume / (Math.PI * (9 - 1) * 2 * share);
          expect(ratio, `axis ${axis.join(',')} angle ${angle}`).toBeGreaterThan(0.98);
          expect(ratio, `axis ${axis.join(',')} angle ${angle}`).toBeLessThanOrEqual(1.0001);
        }
  });

  it('keeps the swept surface where it was about Y: the half revolve covers +Z (z = r sin theta)', () => {
    const tris = revolutionTriangles(annulusProfile, [0, 1, 0], Math.PI, segments);
    const zs = tris.flat().map((v) => v[2]);
    expect(Math.min(...zs)).toBeGreaterThanOrEqual(-1e-9);
    expect(Math.max(...zs)).toBeCloseTo(3, 6);
  });

  it('revolve_profile of a profile on the axis gives a manifold entity', () => {
    const made = execute(createEmptyDocument(), 'revolve_profile', {
      profile: [
        [0, 0],
        [2, 0],
        [2, 5],
        [0, 5],
      ],
      axis: 'z',
    });
    expect(made.affected).toHaveLength(1);
    const tris = solidTriangles(made.document.entities[made.affected[0] as string]!);
    closed(tris);
    expect(analyse(tris).volume).toBeGreaterThan(0);
  });
});

describe('sphere tessellation', () => {
  it('is a closed outward 2-manifold with single-vertex poles and the analytic volume', () => {
    const made = execute(createEmptyDocument(), 'add_sphere', { radius: 3, position: [1, 2, 3] });
    const tris = solidTriangles(made.document.entities[made.affected[0] as string]!);
    closed(tris);
    const { volume } = analyse(
      tris.map(
        ([a, b, c]) =>
          [
            [a[0] - 1, a[1] - 2, a[2] - 3],
            [b[0] - 1, b[1] - 2, b[2] - 3],
            [c[0] - 1, c[1] - 2, c[2] - 3],
          ] as unknown as Tri,
      ),
    );
    expect(volume / ((4 / 3) * Math.PI * 27)).toBeGreaterThan(0.95);
    expect(volume / ((4 / 3) * Math.PI * 27)).toBeLessThanOrEqual(1);
  });
});
