import { describe, expect, it } from 'vitest';
import { axisOfFace } from '@core/geometry/faceAxis';
import type { Triangle } from '@core/geometry/triangles';
import type { Vec3 } from '@core/model/vectors';

/** Side of a cylinder about Z through (cx, cy), from z0 to z1, over `sweep` radians; `taper` shrinks the top radius (a cone). */
function side(radius: number, [cx, cy]: [number, number], [z0, z1]: [number, number], sweep = 2 * Math.PI, taper = 1): Triangle[] {
  const at = (k: number, z: number, r: number): Vec3 => [cx + r * Math.cos((k * sweep) / 24), cy + r * Math.sin((k * sweep) / 24), z];
  return Array.from({ length: 24 }, (_, k): Triangle[] => [
    [at(k, z0, radius), at(k + 1, z0, radius), at(k + 1, z1, radius * taper)],
    [at(k, z0, radius), at(k + 1, z1, radius * taper), at(k, z1, radius * taper)],
  ]).flat();
}
const close = (actual: Vec3 | undefined, expected: Vec3): void =>
  expected.forEach((value, axis) => expect(actual?.[axis]).toBeCloseTo(value, 6));

describe('axisOfFace', () => {
  it('a full hole turns about its centre line, level with its middle', () => {
    const axis = axisOfFace(side(4, [30, -10], [0, 12]));
    expect(axis?.kind).toBe('round');
    close(axis?.point, [30, -10, 6]);
    close(axis?.direction, [0, 0, 1]);
  });

  it('a quarter of a shaft gives the same line', () => {
    const axis = axisOfFace(side(4, [30, -10], [0, 12], Math.PI / 2));
    close(axis?.point, [30, -10, 6]);
  });

  it('a flat face gives its normal through its middle, whichever way it looks', () => {
    const down: Triangle[] = [
      [
        [0, 0, 5],
        [0, 4, 5],
        [6, 4, 5],
      ],
      [
        [0, 0, 5],
        [6, 4, 5],
        [6, 0, 5],
      ],
    ];
    const axis = axisOfFace(down);
    expect(axis?.kind).toBe('flat');
    close(axis?.point, [3, 2, 5]);
    close(axis?.direction, [0, 0, 1]);
  });

  it('has no line for a cone, a wavy face, a bent plate or nothing', () => {
    expect(axisOfFace(side(4, [0, 0], [0, 12], 2 * Math.PI, 0.5))).toBeNull();
    const wavy = side(4, [0, 0], [0, 12]).map((t, k) => t.map(([x, y, z]) => [x * (k < 24 ? 1 : 3), y, z]) as unknown as Triangle);
    expect(axisOfFace(wavy)).toBeNull();
    expect(axisOfFace([])).toBeNull();
    expect(
      axisOfFace([
        [
          [0, 0, 0],
          [0, 0, 0],
          [0, 0, 0],
        ],
      ]),
    ).toBeNull();
  });
});
