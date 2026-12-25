/** Closed forms of belt conveying (S3P-CIV-03, sources.md M1..M4), each checked against an independent computation. */
import { describe, expect, it } from 'vitest';
import {
  GRAVITY_M_S2,
  beltMassPerMetreKg,
  capacity,
  crossSection,
  estimateDriveKw,
  loadCentroidRadiusMm,
  loadedWidthMm,
  middleRollMm,
  idlerMassPerMetreKg,
  secondaryResistanceFactor,
  minConcaveRadiusMm,
  minConvexRadiusMm,
  trajectory,
} from '@aec/plant/materialHandling/beltMath';
import { pathOf, pointAlong } from '@aec/plant/materialHandling/path';
import type { ConveyorRecord } from '@aec/plant/materialHandling/model';

const rad = (degrees: number): number => (degrees * Math.PI) / 180;

/** Area of the loaded profile by the shoelace formula: the trough polygon (middle roll l3, wings (b - l3) / 2) under a sampled parabolic surface of edge slope tan(theta). */
function polygonArea(beltWidthMm: number, troughDeg: number, surchargeDeg: number): number {
  const b = loadedWidthMm(beltWidthMm);
  const lambda = rad(troughDeg);
  const l3 = middleRollMm(beltWidthMm);
  const wing = (b - l3) / 2;
  const top = l3 + 2 * wing * Math.cos(lambda);
  const edgeY = wing * Math.sin(lambda);
  const points: Array<[number, number]> = [
    [-l3 / 2, 0],
    [l3 / 2, 0],
    [top / 2, edgeY],
  ];
  const rise = (top * Math.tan(rad(surchargeDeg))) / 4;
  const steps = 100000;
  for (let k = 1; k < steps; k++) {
    const x = top / 2 - (top * k) / steps;
    points.push([x, edgeY + rise * (1 - (2 * x) ** 2 / top ** 2)]);
  }
  points.push([-top / 2, edgeY]);
  let sum = 0;
  points.forEach(([x, y], index) => {
    const [nx, ny] = points[(index + 1) % points.length] as [number, number];
    sum += x * ny - nx * y;
  });
  return Math.abs(sum) / 2;
}

describe('loaded cross-section (ISO 5048 / DIN 22101 form)', () => {
  it('the loaded width is 0.9 B - 50 mm up to 2000 mm and B - 250 mm above', () => {
    expect(loadedWidthMm(1000)).toBe(850);
    expect(loadedWidthMm(2000)).toBe(1750);
    expect(loadedWidthMm(2200)).toBe(1950);
  });

  it('the middle roll follows the ISO idler table and interpolates the CEMA widths', () => {
    expect(middleRollMm(1000)).toBe(380);
    expect(middleRollMm(800)).toBe(315);
    expect(middleRollMm(914)).toBeCloseTo(315 + (65 * 114) / 200, 9);
    expect(middleRollMm(100)).toBe(130);
    expect(middleRollMm(9000)).toBe(850);
  });

  it('matches the published values: ISO B1000 35 / 20 within 0.113 .. 0.118 m2 (the ISO table), CEMA 36 in 35 / 20 about 0.99 ft2 (within 5 %)', () => {
    const iso = crossSection(1000, 35, 20);
    expect(iso.areaMm2 * 1e-6).toBeGreaterThan(0.1125);
    expect(iso.areaMm2 * 1e-6).toBeLessThan(0.118);
    const cema = (crossSection(914, 35, 20).areaMm2 * 1e-6) / 0.09290304;
    expect(Math.abs(cema - 0.99) / 0.99).toBeLessThan(0.05);
  });

  it('the load covers the loaded width, not the belt: the top of the trough is l3 + (b - l3) cos(lambda), never above b', () => {
    const section = crossSection(1000, 35, 20);
    expect(section.topWidthMm).toBeCloseTo(380 + 470 * Math.cos(rad(35)), 9);
    expect(section.topWidthMm).toBeLessThan(section.loadedWidthMm);
  });

  it.each([
    [1000, 35, 20],
    [800, 30, 25],
    [1400, 45, 15],
    [650, 20, 20],
    [2400, 35, 10],
    [914, 35, 20],
  ])('B %d, trough %d, surcharge %d: trapezoid + parabola equals the numeric profile area to 1e-6', (width, trough, surcharge) => {
    const section = crossSection(width, trough, surcharge);
    expect(Math.abs(section.areaMm2 - polygonArea(width, trough, surcharge)) / section.areaMm2).toBeLessThan(1e-6);
  });

  it('a flat belt carries only the surcharge; no surcharge leaves the trapezoid', () => {
    const flat = crossSection(800, 0, 20);
    expect(flat.trapezoidMm2).toBe(0);
    expect(flat.surchargeMm2).toBeCloseTo((loadedWidthMm(800) ** 2 * Math.tan(rad(20))) / 6, 6);
    expect(crossSection(800, 35, 0).surchargeMm2).toBe(0);
  });
});

describe('capacity (ISO inclination factor)', () => {
  it('Q = 3.6 A v rho k with k = 1 - (A1 / A)(1 - k1), k1 = sqrt((cos^2 delta - cos^2 theta) / (1 - cos^2 theta))', () => {
    const section = crossSection(1000, 35, 20);
    const load = capacity(section, 2.5, 800, 12, 20);
    const k1 = Math.sqrt((Math.cos(rad(12)) ** 2 - Math.cos(rad(20)) ** 2) / (1 - Math.cos(rad(20)) ** 2));
    const k = 1 - (section.surchargeMm2 / section.areaMm2) * (1 - k1);
    expect(load.k).toBeCloseTo(k, 12);
    expect(load.tph).toBeCloseTo(3.6 * (section.areaMm2 * 1e-6) * 2.5 * 800 * k, 9);
    expect(load.volumeM3h).toBeCloseTo((load.tph * 1000) / 800, 6);
    expect(load.massPerMetreKg).toBeCloseTo(section.areaMm2 * 1e-6 * 800, 9);
  });
  it('is 1 on the level and loses the whole surcharge from the surcharge angle', () => {
    const section = crossSection(1000, 35, 20);
    expect(capacity(section, 2.5, 800, 0, 20).k).toBeCloseTo(1, 12);
    expect(capacity(section, 2.5, 800, 20, 20).k).toBeCloseTo(section.trapezoidMm2 / section.areaMm2, 12);
    expect(capacity(section, 2.5, 800, 30, 20).k).toBeCloseTo(section.trapezoidMm2 / section.areaMm2, 12);
    expect(capacity(crossSection(1000, 35, 0), 2.5, 800, 12, 0).k).toBe(1);
  });
  it('doubles with the belt speed', () => {
    const section = crossSection(1200, 35, 20);
    expect(capacity(section, 5, 1000, 0, 20).tph).toBeCloseTo(2 * capacity(section, 2.5, 1000, 0, 20).tph, 9);
  });
});

describe('curve limits and drive estimate', () => {
  it('the concave lift-off radius is T / (belt mass g cos slope): belt only', () => {
    expect(minConcaveRadiusMm(100000, 11, 0)).toBeCloseTo((1000 * 100000) / (11 * GRAVITY_M_S2), 6);
    expect(minConcaveRadiusMm(20000, beltMassPerMetreKg(1000), 12) / 1000).toBeCloseTo(189.5, 1);
    expect(minConcaveRadiusMm(100000, 11, 10)).toBeGreaterThan(minConcaveRadiusMm(100000, 11, 0));
  });
  it('the convex minimum is 12 B, rising with the troughing angle', () => {
    expect(minConvexRadiusMm(1000, 0)).toBe(12000);
    expect(minConvexRadiusMm(1000, 45)).toBe(24000);
  });
  it('the idler rotating mass per metre and the secondary resistance factor C follow their tables', () => {
    expect(idlerMassPerMetreKg(1000, 1200, 3000)).toBeCloseTo(25 / 1.2 + 12 / 3, 9);
    expect(secondaryResistanceFactor(100)).toBe(1.78);
    expect(secondaryResistanceFactor(90)).toBeCloseTo(1.85, 9);
    expect(secondaryResistanceFactor(10)).toBe(1.92);
    expect(secondaryResistanceFactor(50000)).toBe(1);
  });
  it('the drive estimate is (C F_H + F_St) v / eta of the DIN 22101 main resistances', () => {
    const [length, rise, speed, belt, load, idlers] = [100, 10, 2.5, beltMassPerMetreKg(1000), 130, 29];
    const cosDelta = Math.sqrt(length ** 2 - rise ** 2) / length;
    const fh = 0.03 * GRAVITY_M_S2 * length * (idlers + (2 * belt + load) * cosDelta);
    const kw = estimateDriveKw(length, rise, speed, belt, load, idlers);
    expect(kw).toBeCloseTo(((1.78 * fh + load * GRAVITY_M_S2 * rise) * speed) / 1000 / 0.9, 9);
    expect(estimateDriveKw(length, -50, speed, belt, load, idlers)).toBeGreaterThanOrEqual(0);
    expect(estimateDriveKw(0, 0, speed, belt, load, idlers)).toBe(0);
  });
  it('the load centroid sits above the pulley by the belt and half the mean load depth', () => {
    const section = crossSection(1000, 35, 20);
    expect(loadCentroidRadiusMm(800, section)).toBeCloseTo(400 + 12 + section.areaMm2 / section.topWidthMm / 2, 9);
  });
});

describe('discharge trajectory (CEMA)', () => {
  it('a fast belt over a small pulley leaves at the tangent point and lands with the energy of the fall', () => {
    const t = trajectory(2.5, 400, 400, 0, -3000);
    expect(t?.tangentRelease).toBe(true);
    const speed = t?.landing.speedMs ?? 0;
    expect(speed ** 2).toBeCloseTo(2.5 ** 2 + 2 * GRAVITY_M_S2 * 3.4, 6);
    expect(t?.points[0]).toEqual(t?.release);
    expect(t?.landing.xMm).toBeCloseTo(2.5 * (t?.landing.timeS ?? 0) * 1000, 6);
  });
  it('a slow belt wraps the pulley to cos(angle) = v^2 / (g R) (a load of no depth) and leaves on its circle, tangentially', () => {
    const t = trajectory(1, 400, 400, 0, -2000);
    expect(t?.tangentRelease).toBe(false);
    expect(Math.cos(rad(t?.releaseAngleDeg ?? 0))).toBeCloseTo(1 / (GRAVITY_M_S2 * 0.4), 12);
    const [x, y] = [(t?.release.xMm ?? 0) / 1000, (t?.release.yMm ?? 0) / 1000];
    expect(Math.hypot(x, y)).toBeCloseTo(0.4, 9);
    const [vx, vy] = t?.velocityMs ?? [0, 0];
    expect(x * vx + y * vy).toBeCloseTo(0, 9);
    expect(Math.hypot(vx, vy)).toBeCloseTo(1, 12);
  });
  it('a deep load turns with the belt: the centroid leaves at the speed v r / Rb where its normal force vanishes (audit C-24: 61.0 degrees, not 65.4)', () => {
    // hand calculation: v = 1.5 m/s on a 1000 mm pulley with a 12 mm belt, Rb = 0.512 m, centroid r = 0.551 m; omega = 1.5 / 0.512 = 2.92969 rad/s; cos = omega^2 r / g = 0.482256
    const t = trajectory(1.5, 551, 512, 0, -2000);
    expect(t?.tangentRelease).toBe(false);
    expect(t?.releaseAngleDeg).toBeCloseTo((Math.acos((2.9296875 ** 2 * 0.551) / 9.80665) * 180) / Math.PI, 9);
    expect(Math.abs((t?.releaseAngleDeg ?? 0) - 61.0)).toBeLessThan(0.2);
    expect(t?.releaseSpeedMs).toBeCloseTo(2.9296875 * 0.551, 9);
    expect(Math.hypot(...(t?.velocityMs ?? [0, 0]))).toBeCloseTo(2.9296875 * 0.551, 9);
    expect((t?.landing.speedMs ?? 0) ** 2).toBeCloseTo((2.9296875 * 0.551) ** 2 + 2 * GRAVITY_M_S2 * ((t?.release.yMm ?? 0) / 1000 + 2), 9);
  });
  it('the regime is chosen with the tangential speed; a tangent release keeps the belt speed', () => {
    // v^2 / (g r) = 0.918 < 1 but Vs^2 / (g r) = 1.32 >= 1: the load cannot follow the pulley
    const t = trajectory(2.1, 490, 408, 0, -2000);
    expect(t?.tangentRelease).toBe(true);
    expect(t?.releaseSpeedMs).toBe(2.1);
  });
  it('an uphill head slope moves a tangent release back along the belt', () => {
    const t = trajectory(3, 500, 500, 20, -2500);
    expect(t?.tangentRelease).toBe(true);
    expect(t?.releaseAngleDeg).toBeCloseTo(-20, 9);
    expect(t?.velocityMs[1]).toBeGreaterThan(0);
  });
  it('a target above the release point has no trajectory', () => {
    expect(trajectory(2, 400, 400, 0, 5000)).toBeNull();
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
