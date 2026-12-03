/** Closed forms of belt conveying (S3P-CIV-03, sources.md M1..M4), each checked against an independent computation. */
import { describe, expect, it } from 'vitest';
import {
  GRAVITY_M_S2,
  beltMassPerMetreKg,
  capacity,
  crossSection,
  estimateDriveKw,
  loadedWidthMm,
  minConcaveRadiusMm,
  minConvexRadiusMm,
  trajectory,
} from '@aec/plant/materialHandling/beltMath';
import { pathOf, pointAlong } from '@aec/plant/materialHandling/path';
import type { ConveyorRecord } from '@aec/plant/materialHandling/model';

const rad = (degrees: number): number => (degrees * Math.PI) / 180;

/** Area of the loaded profile by the shoelace formula over the trapezoid and a finely sampled surcharge arc. */
function polygonArea(beltWidthMm: number, troughDeg: number, surchargeDeg: number): number {
  const b = loadedWidthMm(beltWidthMm);
  const lambda = rad(troughDeg);
  const roll = b / (1 + 2 * Math.cos(lambda));
  const depth = roll * Math.sin(lambda);
  const points: Array<[number, number]> = [
    [-roll / 2, 0],
    [roll / 2, 0],
    [b / 2, depth],
  ];
  const theta = rad(surchargeDeg);
  if (theta > 0) {
    const r = b / (2 * Math.sin(theta));
    const centreY = depth - r * Math.cos(theta);
    const steps = 200000;
    for (let k = 1; k < steps; k++) {
      const angle = theta - (2 * theta * k) / steps;
      points.push([r * Math.sin(angle), centreY + r * Math.cos(angle)]);
    }
  }
  points.push([-b / 2, depth]);
  let sum = 0;
  points.forEach(([x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length] as [number, number];
    sum += x * ny - nx * y;
  });
  return Math.abs(sum) / 2;
}

describe('loaded cross-section (ISO 5048 / CEMA form)', () => {
  it('the loaded width is 0.9 B - 50 mm up to 2000 mm and B - 250 mm above', () => {
    expect(loadedWidthMm(1000)).toBe(850);
    expect(loadedWidthMm(2000)).toBe(1750);
    expect(loadedWidthMm(2200)).toBe(1950);
  });

  it.each([
    [1000, 35, 20],
    [800, 30, 25],
    [1400, 45, 15],
    [650, 20, 20],
    [2400, 35, 10],
  ])('B %d, trough %d, surcharge %d: the closed form equals the polygon area to 1e-6', (width, trough, surcharge) => {
    const section = crossSection(width, trough, surcharge);
    expect(section.areaMm2).toBeCloseTo(polygonArea(width, trough, surcharge), -1);
    expect(Math.abs(section.areaMm2 - polygonArea(width, trough, surcharge)) / section.areaMm2).toBeLessThan(1e-6);
  });

  it('a flat belt carries only the surcharge segment; no surcharge leaves the trapezoid', () => {
    const flat = crossSection(800, 0, 20);
    expect(flat.trapezoidMm2).toBe(0);
    const [chord, theta] = [loadedWidthMm(800), rad(20)];
    expect(flat.surchargeMm2).toBeCloseTo(((chord * chord) / 4) * ((theta - Math.sin(theta) * Math.cos(theta)) / Math.sin(theta) ** 2), 6);
    expect(crossSection(800, 35, 0).surchargeMm2).toBe(0);
  });
});

describe('capacity', () => {
  it('Q = 3.6 A v rho cos(slope) t/h', () => {
    const section = crossSection(1000, 35, 20);
    const load = capacity(section, 2.5, 800, 12);
    expect(load.tph).toBeCloseTo(3.6 * (section.areaMm2 * 1e-6) * 2.5 * 800 * Math.cos(rad(12)), 9);
    expect(load.volumeM3h).toBeCloseTo((load.tph * 1000) / 800, 6);
    expect(load.massPerMetreKg).toBeCloseTo(section.areaMm2 * 1e-6 * 800, 9);
  });
  it('doubles with the belt speed', () => {
    const section = crossSection(1200, 35, 20);
    expect(capacity(section, 5, 1000, 0).tph).toBeCloseTo(2 * capacity(section, 2.5, 1000, 0).tph, 9);
  });
});

describe('curve limits and drive estimate', () => {
  it('the concave lift-off radius is T / (q g cos slope)', () => {
    expect(minConcaveRadiusMm(100000, 150, 0)).toBeCloseTo((1000 * 100000) / (150 * GRAVITY_M_S2), 6);
    expect(minConcaveRadiusMm(100000, 150, 10)).toBeGreaterThan(minConcaveRadiusMm(100000, 150, 0));
  });
  it('the convex minimum is 12 B, rising with the troughing angle', () => {
    expect(minConvexRadiusMm(1000, 0)).toBe(12000);
    expect(minConvexRadiusMm(1000, 45)).toBe(24000);
  });
  it('the drive estimate is friction plus lift over the efficiency', () => {
    const kw = estimateDriveKw(100, 10, 2.5, beltMassPerMetreKg(1000), 130);
    expect(kw).toBeCloseTo((0.03 * GRAVITY_M_S2 * 100 * (2 * 11 + 130) * 2.5 + 130 * 2.5 * GRAVITY_M_S2 * 10) / 1000 / 0.9, 9);
    expect(estimateDriveKw(100, -50, 2.5, 11, 130)).toBeGreaterThanOrEqual(0);
  });
});

describe('discharge trajectory (CEMA)', () => {
  it('a fast belt over a small pulley leaves at the tangent point and lands with the energy of the fall', () => {
    const t = trajectory(2.5, 400, 0, -3000);
    expect(t?.tangentRelease).toBe(true);
    const speed = t?.landing.speedMs ?? 0;
    expect(speed ** 2).toBeCloseTo(2.5 ** 2 + 2 * GRAVITY_M_S2 * 3.4, 6);
    expect(t?.points[0]).toEqual(t?.release);
    expect(t?.landing.xMm).toBeCloseTo(2.5 * (t?.landing.timeS ?? 0) * 1000, 6);
  });
  it('a slow belt wraps the pulley to cos(angle) = v^2 / (g R) and leaves on its circle, tangentially', () => {
    const t = trajectory(1, 400, 0, -2000);
    expect(t?.tangentRelease).toBe(false);
    expect(Math.cos(rad(t?.releaseAngleDeg ?? 0))).toBeCloseTo(1 / (GRAVITY_M_S2 * 0.4), 12);
    const [x, y] = [(t?.release.xMm ?? 0) / 1000, (t?.release.yMm ?? 0) / 1000];
    expect(Math.hypot(x, y)).toBeCloseTo(0.4, 9);
    const [vx, vy] = t?.velocityMs ?? [0, 0];
    expect(x * vx + y * vy).toBeCloseTo(0, 9);
    expect(Math.hypot(vx, vy)).toBeCloseTo(1, 12);
  });
  it('an uphill head slope moves a tangent release back along the belt', () => {
    const t = trajectory(3, 500, 20, -2500);
    expect(t?.tangentRelease).toBe(true);
    expect(t?.releaseAngleDeg).toBeCloseTo(-20, 9);
    expect(t?.velocityMs[1]).toBeGreaterThan(0);
  });
  it('a target above the release point has no trajectory', () => {
    expect(trajectory(2, 400, 0, 5000)).toBeNull();
  });
});

describe('path geometry', () => {
  const record = (sections: ConveyorRecord['sections'], slope = 0): ConveyorRecord => ({
    id: 'conv-1',
    mark: 'CV-1',
    origin: [1000, 2000, 3000],
    headingDeg: 90,
    startSlopeDeg: slope,
    sections,
    beltWidthMm: 1000,
    troughDeg: 35,
    idlerSpacingMm: 1200,
    returnIdlerSpacingMm: 3000,
    headPulleyDiameterMm: 800,
    tailPulleyDiameterMm: 630,
    beltSpeedMs: 2.5,
    material: 'coal',
    densityKgM3: 800,
    surchargeDeg: 25,
    driveKw: 10,
  });

  it('a straight at slope 10 degrees heading +Y rises by L sin(slope)', () => {
    const path = pathOf(record([{ kind: 'straight', lengthMm: 10000 }], 10));
    if ('problem' in path) throw new Error(path.problem);
    const last = path.stations[1]?.point ?? [0, 0, 0];
    expect(last[0]).toBeCloseTo(1000, 6);
    expect(last[1]).toBeCloseTo(2000 + 10000 * Math.cos(rad(10)), 6);
    expect(last[2]).toBeCloseTo(3000 + 10000 * Math.sin(rad(10)), 6);
    expect(path.lengthMm).toBe(10000);
  });
  it('a concave arc of radius R and angle A from the horizontal ends at (R sin A, R (1 - cos A)); a convex one back to the horizontal continues tangent', () => {
    const path = pathOf(
      record([
        { kind: 'curve', curve: 'concave', radiusMm: 20000, angleDeg: 10 },
        { kind: 'curve', curve: 'convex', radiusMm: 20000, angleDeg: 10 },
      ]),
    );
    if ('problem' in path) throw new Error(path.problem);
    const middle = path.stations.find((station) => station.section === 0 && station.slopeDeg === 10)?.point ?? [0, 0, 0];
    expect(middle[1] - 2000).toBeCloseTo(20000 * Math.sin(rad(10)), 6);
    expect(middle[2] - 3000).toBeCloseTo(20000 * (1 - Math.cos(rad(10))), 6);
    const end = path.stations[path.stations.length - 1];
    expect(end?.slopeDeg).toBeCloseTo(0, 12);
    expect(end?.point[2] ?? 0).toBeCloseTo(3000 + 2 * 20000 * (1 - Math.cos(rad(10))), 6);
    expect(path.lengthMm).toBeCloseTo(2 * 20000 * rad(10), 6);
  });
  it('pointAlong interpolates on a straight and clamps beyond the ends', () => {
    const path = pathOf(record([{ kind: 'straight', lengthMm: 10000 }]));
    if ('problem' in path) throw new Error(path.problem);
    expect(pointAlong(path, 2500).point[1]).toBeCloseTo(4500, 9);
    expect(pointAlong(path, 99999).point[1]).toBeCloseTo(12000, 9);
    expect(pointAlong(path, -5).point[1]).toBeCloseTo(2000, 9);
  });
  it('rejects a path whose slope would reach 89 degrees and non-positive lengths', () => {
    expect('problem' in pathOf(record([{ kind: 'curve', curve: 'concave', radiusMm: 1000, angleDeg: 90 }]))).toBe(true);
    expect('problem' in pathOf(record([{ kind: 'straight', lengthMm: 0 }]))).toBe(true);
    expect('problem' in pathOf(record([{ kind: 'straight', lengthMm: 1000 }], 89.5))).toBe(true);
  });
});
