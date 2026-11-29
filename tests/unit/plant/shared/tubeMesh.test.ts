/** Mitred polyline tubes: one closed manifold body per continuous chain, outward normals, mitre planes shared face to face. */

import { describe, expect, it } from 'vitest';
import type { Vec3 } from '@core/model/types';
import { findProfile, profileOutline, sectionProperties } from '@aec/steel/profiles';
import { toePlateProfile } from '@aec/plant/structures/railing/railingMeasure';
import type { SteelProfile } from '@aec/steel/profiles';
import { sweepPolyline } from '@aec/shared/tubeMesh';
import { edgeStats, signedVolume } from './meshChecks';

const length = (points: ReadonlyArray<Vec3>): number =>
  points.slice(1).reduce((sum, point, i) => {
    const before = points[i] as Vec3;
    return sum + Math.hypot(point[0] - before[0], point[1] - before[1], point[2] - before[2]);
  }, 0);

const TUBE = findProfile('CHS48.3x3.2') as SteelProfile;
const PLATE = toePlateProfile(100);

function expectOneBody(points: Vec3[], profile: SteelProfile, closed = false, tolerance = 2): void {
  const { outer, holes } = profileOutline(profile);
  const meshes = sweepPolyline(outer, holes, points, 1, closed);
  expect(meshes).toHaveLength(1);
  const mesh = meshes[0]!;
  expect(edgeStats(mesh)).toEqual({ uses: new Set([2]), orientedPairs: true, bodies: 1 });
  const expected = sectionProperties(profile).area * length(points);
  expect(signedVolume(mesh) / expected).toBeCloseTo(1, tolerance);
}

describe('sweepPolyline', () => {
  it('turns a 90 degree corner as one mitred manifold tube (hollow and flat profiles)', () => {
    const corner: Vec3[] = [
      [0, 0, 100],
      [3000, 0, 100],
      [3000, 2000, 100],
    ];
    expectOneBody(corner, TUBE);
    expectOneBody(corner, PLATE, false, 1);
  });

  it('keeps one body through slope changes and mixed turns (stair flight, landing, return flight)', () => {
    expectOneBody(
      [
        [0, 0, 0],
        [4000, 0, 2500],
        [5000, 0, 2500],
        [5000, 1000, 2500],
        [1000, 1000, 0],
      ],
      TUBE,
      false,
      1,
    );
  });

  it('closes a ring of a solid section into one torus and cuts a hollow one open with a thin gap, so each is ONE connected body (no separate bore shell)', () => {
    const ring: Vec3[] = Array.from(
      { length: 25 },
      (_, i): Vec3 => [3000 * Math.cos(((i % 24) / 24) * 2 * Math.PI), 3000 * Math.sin(((i % 24) / 24) * 2 * Math.PI), 1100],
    );
    expectOneBody(ring, TUBE, true);
    expectOneBody(ring, PLATE, true, 1);
  });

  it('cuts an unmitrable chain (hairpin) into separate tubes instead of spiking', () => {
    const profile = TUBE;
    const { outer, holes } = profileOutline(profile);
    const meshes = sweepPolyline(
      outer,
      holes,
      [
        [0, 0, 0],
        [1000, 0, 0],
        [0, 10, 0],
      ],
      1,
    );
    expect(meshes).toHaveLength(2);
    for (const mesh of meshes) expect(signedVolume(mesh)).toBeGreaterThan(0);
  });

  it('cuts a segment too short for the section at a sharp turn and ignores degenerate input', () => {
    const profile = PLATE;
    const { outer, holes } = profileOutline(profile);
    const short = sweepPolyline(
      outer,
      holes,
      [
        [0, 0, 0],
        [1000, 0, 0],
        [1000, 0, 30],
        [0, 0, 30],
      ],
      1,
    );
    expect(short.length).toBeGreaterThan(1);
    for (const mesh of short) expect(signedVolume(mesh)).toBeGreaterThan(0);
    expect(
      sweepPolyline(
        outer,
        holes,
        [
          [1, 1, 1],
          [1, 1, 1],
        ],
        1,
      ),
    ).toEqual([]);
    expect(sweepPolyline(outer, holes, [[0, 0, 0]], 1)).toEqual([]);
  });

  it('opens a closed request whose frame does not return (twisting 3D loop) instead of failing', () => {
    const profile = TUBE;
    const { outer, holes } = profileOutline(profile);
    const loop: Vec3[] = [
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 1000, 500],
      [0, 1000, 0],
      [0, 0, 0],
    ];
    const meshes = sweepPolyline(outer, holes, loop, 1, true);
    expect(meshes.length).toBeGreaterThanOrEqual(1);
    for (const mesh of meshes) expect(signedVolume(mesh)).toBeGreaterThan(0);
  });
});
