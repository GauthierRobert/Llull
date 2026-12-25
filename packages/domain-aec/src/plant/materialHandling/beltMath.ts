/**
 * Closed forms of belt conveying (gap 12 S3P-CIV-03; sources.md M1..M4). Lengths in mm unless a name says metres; angles in degrees at the API, radians inside; pure.
 * - Loaded cross-section of a 3-roll troughed belt (ISO 5048 / DIN 22101): loaded width b = 0.9 B - 50 mm (B <= 2000) or B - 250 mm is the developed width of the load on the belt; the middle roll is l3 long
 *   (the ISO idler table, `middleRollMm`), each wing carries (b - l3) / 2 at the trough angle lambda: the trough part is the trapezoid A2 = [l3 + (b - l3) / 2 cos(lambda)] (b - l3) / 2 sin(lambda),
 *   the surcharge above the straight line across the top (width top = l3 + (b - l3) cos(lambda)) is the ISO parabola A1 = top^2 tan(theta) / 6.
 * - Capacity Q [t/h] = 3.6 A v rho k with the ISO inclination factor k = 1 - (A1 / A)(1 - k1), k1 = sqrt((cos^2(delta) - cos^2(theta)) / (1 - cos^2(theta))) (k1 = 0 from delta >= theta).
 * - Discharge trajectory at the head pulley (CEMA): on the pulley the load turns with the belt without slip, at the angular speed v / Rb of the belt surface Rb = R + belt thickness, so its centroid at r = Rb + load depth / 2
 *   moves at the tangential speed Vs = v r / Rb. It leaves where gravity's component towards the pulley centre g cos(theta) falls to the centripetal acceleration Vs^2 / r: cos(theta_release) = Vs^2 / (g r) = v^2 r / (g Rb^2)
 *   (theta from the vertical, forward positive), then a projectile with the speed Vs. When Vs^2 / (g r) >= cos(belt slope) (fast belt) it leaves at the tangent point before it turns, with the belt speed v.
 */

export const GRAVITY_M_S2 = 9.80665;
const rad = (degrees: number): number => (degrees * Math.PI) / 180;

/** Loaded width of the belt b, mm (ISO 5048: 0.9 B - 50 for B <= 2000 mm, else B - 250). */
export const loadedWidthMm = (beltWidthMm: number): number => (beltWidthMm <= 2000 ? 0.9 * beltWidthMm - 50 : beltWidthMm - 250);

/** Middle roll length of the 3-roll troughing idler by belt width, mm (ISO / DIN idler tables as recalled: sources.md M1); other widths (the CEMA series) interpolate linearly, clamped to the table. */
const MIDDLE_ROLLS: ReadonlyArray<readonly [number, number]> = [
  [300, 130],
  [400, 160],
  [500, 200],
  [650, 250],
  [800, 315],
  [1000, 380],
  [1200, 465],
  [1400, 530],
  [1600, 600],
  [1800, 670],
  [2000, 750],
  [2200, 800],
  [2400, 850],
];
export function middleRollMm(beltWidthMm: number): number {
  const first = MIDDLE_ROLLS[0] as readonly [number, number];
  const last = MIDDLE_ROLLS[MIDDLE_ROLLS.length - 1] as readonly [number, number];
  if (beltWidthMm <= first[0]) return first[1];
  if (beltWidthMm >= last[0]) return last[1];
  for (let k = 1; k < MIDDLE_ROLLS.length; k++) {
    const [[w0, l0], [w1, l1]] = [MIDDLE_ROLLS[k - 1] as readonly [number, number], MIDDLE_ROLLS[k] as readonly [number, number]];
    if (beltWidthMm <= w1) return l0 + ((l1 - l0) * (beltWidthMm - w0)) / (w1 - w0);
  }
  return last[1];
}

export interface CrossSection {
  readonly loadedWidthMm: number;
  /** Middle roll length l3, mm. */
  readonly rollLengthMm: number;
  /** Width of the load across the top of the trough, mm. */
  readonly topWidthMm: number;
  /** Trough part A2 (trapezoid) and surcharge part A1 (parabola), mm2. */
  readonly trapezoidMm2: number;
  readonly surchargeMm2: number;
  readonly areaMm2: number;
  /** Rise of the loaded wing, mm. */
  readonly troughDepthMm: number;
}

export function crossSection(beltWidthMm: number, troughDeg: number, surchargeDeg: number): CrossSection {
  const b = loadedWidthMm(beltWidthMm);
  const lambda = rad(troughDeg);
  const l3 = Math.min(middleRollMm(beltWidthMm), b);
  const wing = (b - l3) / 2;
  const top = l3 + 2 * wing * Math.cos(lambda);
  const trapezoid = (l3 + wing * Math.cos(lambda)) * (wing * Math.sin(lambda));
  const surcharge = (top * top * Math.tan(rad(surchargeDeg))) / 6;
  return {
    loadedWidthMm: b,
    rollLengthMm: l3,
    topWidthMm: top,
    trapezoidMm2: trapezoid,
    surchargeMm2: surcharge,
    areaMm2: trapezoid + surcharge,
    troughDepthMm: wing * Math.sin(lambda),
  };
}

/** The ISO 5048 inclination factor k = 1 - (A1 / A)(1 - k1), k1 = sqrt((cos^2 delta - cos^2 theta) / (1 - cos^2 theta)); the surcharge is lost (k1 = 0) from delta >= theta. */
export function inclinationFactor(section: CrossSection, inclinationDeg: number, surchargeDeg: number): number {
  if (section.surchargeMm2 <= 0 || section.areaMm2 <= 0) return 1;
  const [cosDelta, cosTheta] = [Math.cos(rad(inclinationDeg)), Math.cos(rad(surchargeDeg))];
  const k1 = cosDelta <= cosTheta ? 0 : Math.sqrt((cosDelta * cosDelta - cosTheta * cosTheta) / (1 - cosTheta * cosTheta));
  return 1 - (section.surchargeMm2 / section.areaMm2) * (1 - k1);
}

export interface Capacity {
  readonly areaM2: number;
  readonly volumeM3h: number;
  readonly tph: number;
  readonly massPerMetreKg: number;
  readonly k: number;
}

/** Capacity at the steepest inclination `inclinationDeg`; `massPerMetreKg` is the load per metre of belt A rho (the load of the loaded cross-section, before the inclination reduction). */
export function capacity(
  section: CrossSection,
  speedMs: number,
  densityKgM3: number,
  inclinationDeg: number,
  surchargeDeg: number,
): Capacity {
  const areaM2 = section.areaMm2 * 1e-6;
  const k = inclinationFactor(section, inclinationDeg, surchargeDeg);
  const massPerMetreKg = areaM2 * densityKgM3;
  return { areaM2, volumeM3h: 3600 * areaM2 * speedMs * k, tph: 3.6 * massPerMetreKg * speedMs * k, massPerMetreKg, k };
}

/** Belt mass per metre, kg/m: a named default of 11 kg/m2 of belt (steel-cord and fabric belts of 10 to 20 mm). */
export const BELT_KG_M2 = 11;
export const beltMassPerMetreKg = (beltWidthMm: number): number => (BELT_KG_M2 * beltWidthMm) / 1000;

/** Smallest concave (sag) radius that keeps the belt on the idlers under tension `tensionN`: R = T / (m'_G g cos(slope)) with the BELT mass per metre only (DIN 22101 / CEMA: a part-loaded belt lifts off first), slope = the steepest in the curve. */
export const minConcaveRadiusMm = (tensionN: number, beltKgPerM: number, slopeDeg: number): number =>
  (1000 * tensionN) / (beltKgPerM * GRAVITY_M_S2 * Math.cos(rad(slopeDeg)));

/** Smallest convex (crest) radius, mm: a named default of 12 x belt width, rising 100 % at 45 degrees of troughing (the wings stretch more over a crest); the project replaces it with the belt maker's value. */
export const CONVEX_RADIUS_FACTOR = 12;
export const minConvexRadiusMm = (beltWidthMm: number, troughDeg: number): number =>
  CONVEX_RADIUS_FACTOR * beltWidthMm * (1 + troughDeg / 45);

export interface TrajectoryPoint {
  /** Forward (discharge direction) and up from the head pulley centre, mm. */
  readonly xMm: number;
  readonly yMm: number;
  readonly timeS: number;
}

export interface Trajectory {
  /** Angle of the release point from the vertical above the pulley centre, forward positive, degrees. */
  readonly releaseAngleDeg: number;
  readonly release: TrajectoryPoint;
  readonly velocityMs: readonly [number, number];
  readonly points: readonly TrajectoryPoint[];
  readonly landing: TrajectoryPoint & { readonly speedMs: number; readonly angleDeg: number };
  /** Speed of the load centroid at release, m/s: the belt speed at a tangent release, Vs = v r / Rb after wrapping the pulley. */
  readonly releaseSpeedMs: number;
  /** Whether the load leaves at the belt tangent point (Vs^2 / (g r) >= cos(slope)) rather than after wrapping the pulley. */
  readonly tangentRelease: boolean;
}

/**
 * The stream leaving the head pulley, down to the level `targetYMm` (relative to the pulley centre, below the release point).
 * @invariant landing speed^2 = release speed^2 + 2 g (release height - target height); the release point lies on the circle of the load centroid; sampled `samples` points from release to landing, uniform in time
 */
export function trajectory(
  speedMs: number,
  centroidRadiusMm: number,
  beltSurfaceRadiusMm: number,
  slopeDeg: number,
  targetYMm: number,
  samples = 24,
): Trajectory | null {
  const radius = centroidRadiusMm / 1000;
  const wrappedSpeed = (speedMs * centroidRadiusMm) / beltSurfaceRadiusMm;
  const slope = rad(slopeDeg);
  const ratio = (wrappedSpeed * wrappedSpeed) / (GRAVITY_M_S2 * radius);
  const tangent = Math.cos(-slope) <= ratio;
  const theta = tangent ? -slope : Math.acos(ratio);
  const releaseSpeed = tangent ? speedMs : wrappedSpeed;
  const x0 = radius * Math.sin(theta);
  const y0 = radius * Math.cos(theta);
  const vx = releaseSpeed * Math.cos(theta);
  const vy = -releaseSpeed * Math.sin(theta);
  const yTarget = targetYMm / 1000;
  const discriminant = vy * vy + 2 * GRAVITY_M_S2 * (y0 - yTarget);
  if (!(discriminant >= 0)) return null;
  const total = (vy + Math.sqrt(discriminant)) / GRAVITY_M_S2;
  if (!(total >= 0)) return null;
  const at = (t: number): TrajectoryPoint => ({
    xMm: (x0 + vx * t) * 1000,
    yMm: (y0 + vy * t - 0.5 * GRAVITY_M_S2 * t * t) * 1000,
    timeS: t,
  });
  const points = Array.from({ length: samples + 1 }, (_, k) => at((total * k) / samples));
  const landingVy = vy - GRAVITY_M_S2 * total;
  return {
    releaseAngleDeg: (theta * 180) / Math.PI,
    release: at(0),
    velocityMs: [vx, vy],
    releaseSpeedMs: releaseSpeed,
    points,
    landing: { ...at(total), speedMs: Math.hypot(vx, landingVy), angleDeg: (Math.atan2(-landingVy, vx) * 180) / Math.PI },
    tangentRelease: tangent,
  };
}

/** Belt thickness, mm (a named default of 12 mm: the bodies and the load-centroid radius read it). */
export const BELT_THICKNESS_MM = 12;

/** Radius of the carrying surface of the belt on the head pulley, mm: the belt speed is taken there. */
export const beltSurfaceRadiusMm = (pulleyDiameterMm: number): number => pulleyDiameterMm / 2 + BELT_THICKNESS_MM;

/** Radius of the load centroid at the head pulley: the belt surface + half the mean load depth (area / top width). */
export const loadCentroidRadiusMm = (pulleyDiameterMm: number, section: CrossSection): number =>
  beltSurfaceRadiusMm(pulleyDiameterMm) + section.areaMm2 / section.topWidthMm / 2;

/**
 * Rotating mass of the idlers per metre of belt m'_R, kg/m (DIN 22101: carry set mass / carry pitch + return roll mass / return pitch): named defaults of 25 kg of rotating mass per metre of belt width for a
 * carry set (three rolls) and 12 kg for a return roll; the project replaces them with the idler maker's masses.
 */
export const CARRY_SET_KG_PER_M = 25;
export const RETURN_ROLL_KG_PER_M = 12;
export const idlerMassPerMetreKg = (beltWidthMm: number, carryPitchMm: number, returnPitchMm: number): number =>
  ((CARRY_SET_KG_PER_M * beltWidthMm) / 1000 / carryPitchMm + (RETURN_ROLL_KG_PER_M * beltWidthMm) / 1000 / returnPitchMm) * 1000;

/** The DIN 22101 coefficient C of the secondary resistances by conveyor length, m (as recalled: sources.md M4), linearly interpolated, 1.0 beyond 2000 m. */
const C_TABLE: ReadonlyArray<readonly [number, number]> = [
  [80, 1.92],
  [100, 1.78],
  [150, 1.58],
  [200, 1.45],
  [300, 1.31],
  [400, 1.25],
  [500, 1.2],
  [1000, 1.09],
  [2000, 1.0],
];
export function secondaryResistanceFactor(lengthM: number): number {
  const first = C_TABLE[0] as readonly [number, number];
  if (lengthM <= first[0]) return first[1];
  for (let k = 1; k < C_TABLE.length; k++) {
    const [[l0, c0], [l1, c1]] = [C_TABLE[k - 1] as readonly [number, number], C_TABLE[k] as readonly [number, number]];
    if (lengthM <= l1) return c0 + ((c1 - c0) * (lengthM - l0)) / (l1 - l0);
  }
  return 1;
}

/**
 * Estimated drive power, kW (DIN 22101 main resistances): P = (C F_H + F_St) v / eta with F_H = f g L [m'_R + (2 m'_G + m'_L) cos(delta)] (artificial friction factor f = 0.03, idler rotating mass m'_R, belt m'_G, load m'_L,
 * delta from the mean slope), F_St = m'_L g H the lifting force, C the secondary resistance factor of the length and eta = 0.9. Special resistances (skirts, scrapers, ploughs) are not included: a first drive size, not a design.
 */
export const DRIVE_FRICTION_FACTOR = 0.03;
export const DRIVE_EFFICIENCY = 0.9;
export function estimateDriveKw(
  lengthM: number,
  riseM: number,
  speedMs: number,
  beltKgPerM: number,
  loadKgPerM: number,
  idlerKgPerM: number,
): number {
  const horizontal = Math.sqrt(Math.max(0, lengthM * lengthM - riseM * riseM));
  const cosDelta = lengthM > 0 ? horizontal / lengthM : 1;
  const friction = DRIVE_FRICTION_FACTOR * GRAVITY_M_S2 * lengthM * (idlerKgPerM + (2 * beltKgPerM + loadKgPerM) * cosDelta);
  const lift = loadKgPerM * GRAVITY_M_S2 * riseM;
  return Math.max(0, ((secondaryResistanceFactor(lengthM) * friction + lift) * speedMs) / 1000 / DRIVE_EFFICIENCY);
}
