/** PHY-16 M3: least-squares circle of a fibre (radius, centre, turned angle) on synthetic arcs, to 1e-9. */
import { describe, expect, it } from 'vitest';
import type { Vec3 } from '@core/model/vectors';
import { fitArc as fitAny, type ArcFit } from '@cae/process/arcFit';

/** The fit of a curved fibre (null for 'straight' or a refusal). */
const fitArc = (points: readonly Vec3[], normal: Vec3): ArcFit | null => {
  const fit = fitAny(points, normal);
  return fit === 'straight' ? null : fit;
};

/** Points of an arc of `radius` about `centre` in the plane with orthonormal basis (e1, e2), from `start` to `start + sweep` radians. */
function arc(radius: number, centre: Vec3, e1: Vec3, e2: Vec3, start: number, sweep: number, count: number): Vec3[] {
  return Array.from({ length: count }, (_, index) => {
    const angle = start + (sweep * index) / (count - 1);
    const [c, s] = [radius * Math.cos(angle), radius * Math.sin(angle)];
    return [centre[0] + c * e1[0] + s * e2[0], centre[1] + c * e1[1] + s * e2[1], centre[2] + c * e1[2] + s * e2[2]];
  });
}

const XY: readonly [Vec3, Vec3] = [
  [1, 0, 0],
  [0, 1, 0],
];

describe('fitArc', () => {
  it('recovers radius, centre and angle of an exact arc in the xy plane to 1e-9', () => {
    const fit = fitArc(arc(7.3, [1.5, -2, 0], XY[0], XY[1], -0.4, 1.1, 41), [0, 0, 1]);
    expect(fit?.radius).toBeCloseTo(7.3, 9);
    expect(fit?.centre[0]).toBeCloseTo(1.5, 9);
    expect(fit?.centre[1]).toBeCloseTo(-2, 9);
    expect(fit?.centre[2]).toBeCloseTo(0, 9);
    expect(fit?.angleRad).toBeCloseTo(1.1, 9);
    expect(fit?.residualRms).toBeLessThan(1e-9);
    expect(fit?.points).toBe(41);
  });

  it('works in a tilted plane of 3D space, from any normal length, and for a clockwise sweep (negative angle)', () => {
    const n: Vec3 = [1, 2, 2];
    const e1: Vec3 = [2 / 3, 1 / 3, -2 / 3];
    const e2: Vec3 = [(n[1] * e1[2] - n[2] * e1[1]) / 3, (n[2] * e1[0] - n[0] * e1[2]) / 3, (n[0] * e1[1] - n[1] * e1[0]) / 3];
    const fit = fitArc(arc(120.25, [10, 20, 30], e1, e2, 0.3, -0.7, 25), [5, 10, 10]);
    expect(fit?.radius).toBeCloseTo(120.25, 7);
    for (const [index, value] of [10, 20, 30].entries()) expect(fit?.centre[index]).toBeCloseTo(value, 7);
    expect(fit?.angleRad).toBeCloseTo(-0.7, 9);
  });

  it('turns through more than a half circle without wrapping', () => {
    const fit = fitArc(arc(2, [0, 0, 0], XY[0], XY[1], 0, 4.5, 60), [0, 0, 1]);
    expect(fit?.angleRad).toBeCloseTo(4.5, 9);
    expect(fit?.radius).toBeCloseTo(2, 9);
  });

  it('reports the residual of points off a circle and still fits (Gauss-Newton on the geometric residual)', () => {
    const noisy = arc(10, [0, 0, 0], XY[0], XY[1], 0, 1, 30).map((point, index): Vec3 => {
      const bump = index % 2 === 0 ? 0.01 : -0.01;
      return [point[0] * (1 + bump / 10), point[1] * (1 + bump / 10), 0];
    });
    const fit = fitArc(noisy, [0, 0, 1]);
    expect(fit?.radius).toBeCloseTo(10, 1);
    expect(fit?.residualRms).toBeGreaterThan(1e-3);
    expect(fit?.residualRms).toBeLessThan(0.02);
  });

  it('classifies collinear points as straight and refuses fewer than 3 points, a zero or non-finite normal and non-finite coordinates', () => {
    const line: Vec3[] = [0, 1, 2, 3, 4].map((x): Vec3 => [x, 2 * x, 0]);
    expect(fitAny(line, [0, 0, 1])).toBe('straight');
    expect(
      fitAny(
        Array.from({ length: 5 }, (): Vec3 => [1, 1, 1]),
        [0, 0, 1],
      ),
    ).toBeNull();
    expect(fitAny(line.slice(0, 2), [0, 0, 1])).toBeNull();
    const points = arc(1, [0, 0, 0], XY[0], XY[1], 0, 1, 5);
    expect(fitAny(points, [0, 0, 0])).toBeNull();
    expect(fitAny(points, [0, Number.NaN, 1])).toBeNull();
    expect(fitAny([...points, [Number.NaN, 0, 0]], [0, 0, 1])).toBeNull();
  });

  it('fits a nearly straight arc (sagitta 1e-6 of the chord) and 3 to 5 noisy points without letting Gauss-Newton make it worse', () => {
    const flat = arc(1e6, [0, 1e6, 0], XY[0], XY[1], -Math.PI / 2 - 0.5e-6, 1e-6, 9);
    const fit = fitArc(flat, [0, 0, 1]);
    expect(fit?.radius).toBeGreaterThan(0.99e6);
    expect(fit?.radius).toBeLessThan(1.01e6);
    expect(fit?.angleRad).toBeCloseTo(1e-6, 9);
    for (const count of [3, 4, 5]) {
      const noisy = arc(5, [0, 0, 0], XY[0], XY[1], 0, 0.8, count).map(
        (point, index): Vec3 => [point[0] + 1e-3 * ((index % 2) - 0.5), point[1], 0],
      );
      const noisyFit = fitArc(noisy, [0, 0, 1]);
      expect(noisyFit).not.toBeNull();
      expect(Math.abs((noisyFit?.radius ?? 0) / 5 - 1)).toBeLessThan(0.1);
      const cost = (radius: number, centre: Vec3): number =>
        noisy.reduce((sum, p) => sum + (Math.hypot(p[0] - centre[0], p[1] - centre[1]) - radius) ** 2, 0);
      expect(cost(noisyFit?.radius ?? 0, noisyFit?.centre ?? [0, 0, 0])).toBeLessThanOrEqual(cost(5, [0, 0, 0]) + 1e-12);
    }
  });
});
