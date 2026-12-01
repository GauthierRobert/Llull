/** The linear-route kernel (TR-S3P-01 / TR-HVC-01): compass legs, collinear merge, turn detection, polyline length. */

import { describe, expect, it } from 'vitest';
import {
  angleBetweenDeg,
  directionLabel,
  epsilonFor,
  keptIndices,
  legVector,
  polylineLength,
  turnsOf,
  unitVector,
  walkLegs,
} from '@aec/systems/shared/linearRoute';

describe('linearRoute', () => {
  it('walks compass and vector legs from a start point', () => {
    const walked = walkLegs(
      [0, 0, 1000],
      [
        { direction: '+X', length: 2000 },
        { direction: [0, 3, 0], length: 1000 },
        { direction: '-Z', length: 500 },
      ],
    );
    expect(walked).toEqual({
      ok: true,
      points: [
        [0, 0, 1000],
        [2000, 0, 1000],
        [2000, 1000, 1000],
        [2000, 1000, 500],
      ],
    });
    expect(polylineLength(walked.ok ? walked.points : [])).toBe(3500);
  });

  it('reports a zero direction or a non-positive leg instead of throwing', () => {
    expect(walkLegs([0, 0, 0], [{ direction: [0, 0, 0], length: 5 }])).toMatchObject({ ok: false, leg: 0 });
    expect(
      walkLegs(
        [0, 0, 0],
        [
          { direction: '+X', length: 5 },
          { direction: '+Y', length: 0 },
        ],
      ),
    ).toMatchObject({ ok: false, leg: 1 });
  });

  it('detects turns with their angle and plane (horizontal, vertical, oblique)', () => {
    const turns = turnsOf([
      [0, 0, 0],
      [1000, 0, 0],
      [1000, 1000, 0],
      [1000, 1000, 1000],
    ]);
    expect(turns.map((turn) => turn.plane)).toEqual(['horizontal', 'vertical']);
    expect(
      turnsOf([
        [0, 0, 0],
        [1000, 0, 0],
        [1000, 1000, 1000],
      ])[0]?.plane,
    ).toBe('oblique');
    expect(turns[0]?.angleDeg).toBeCloseTo(90, 9);
    expect(
      turnsOf([
        [0, 0, 0],
        [1, 0, 0],
        [3, 0, 0],
      ]),
    ).toEqual([]);
    expect(
      turnsOf([
        [0, 0, 0],
        [1, 0, 0],
        [0, 0, 0],
      ])[0]?.plane,
    ).toBe('vertical');
  });

  it('merges collinear points and labels compass directions', () => {
    expect(
      keptIndices([
        [0, 0, 0],
        [1, 0, 0],
        [2, 0, 0],
        [2, 1, 0],
      ]),
    ).toEqual([0, 2, 3]);
    expect(keptIndices([[0, 0, 0]])).toEqual([0]);
    expect(directionLabel([0, -1, 0])).toBe('-Y');
    expect(directionLabel([0.6, 0.8, 0])).toEqual([0.6, 0.8, 0]);
    expect(legVector('+Z')).toEqual([0, 0, 1]);
    expect(unitVector([0, 0, 0])).toEqual([0, 0, 0]);
    expect(angleBetweenDeg([1, 0, 0], [0, 1, 0])).toBeCloseTo(90, 9);
    expect(epsilonFor([1e6, 0, 0])).toBeCloseTo(1, 9);
  });
});
