/**
 * Closed forms of belt conveying (gap 12 S3P-CIV-03; sources.md M1..M4). Lengths in mm unless a name says metres; angles in degrees at the API, radians inside; pure.
 * - Loaded cross-section of a 3-roll troughed belt (ISO 5048 / CEMA form): loaded width b = 0.9 B - 50 mm (B <= 2000) or B - 250 mm, three equal rolls (centre roll l, wing rolls l, l = b / (1 + 2 cos lambda)),
 *   the load below the surface line is the trapezoid (l + b) / 2 x l sin(lambda), above it a circular segment of surcharge angle theta: r = b / (2 sin theta), A = r^2 (theta - sin theta cos theta).
 * - Capacity Q [t/h] = 3.6 A v rho k, k = cos(inclination) (named default of the inclination reduction).
 * - Discharge trajectory at the head pulley (CEMA): the load leaves the pulley where gravity's component towards the pulley centre g cos(theta) falls to the centripetal acceleration v^2 / R,
 *   cos(theta_release) = v^2 / (g R) (theta from the vertical, forward positive; immediately at the tangent point when v^2 / (g R) >= cos(belt slope)); then a projectile with the tangent velocity.
 */

export const GRAVITY_M_S2 = 9.80665;
const rad = (degrees: number): number => (degrees * Math.PI) / 180;

/** Loaded width of the belt b, mm (ISO 5048: 0.9 B - 50 for B <= 2000 mm, else B - 250). */
export const loadedWidthMm = (beltWidthMm: number): number => (beltWidthMm <= 2000 ? 0.9 * beltWidthMm - 50 : beltWidthMm - 250);

export interface CrossSection {
  readonly loadedWidthMm: number;
  readonly rollLengthMm: number;
  readonly trapezoidMm2: number;
  readonly surchargeMm2: number;
  readonly areaMm2: number;
  /** Height of the trough (wing roll rise), mm. */
  readonly troughDepthMm: number;
}

/** Area of a circular segment of half-central-angle `theta` (the surcharge angle) over the chord `chord`. */
function segmentArea(chord: number, thetaRad: number): number {
  if (thetaRad < 1e-9) return 0;
  const r = chord / (2 * Math.sin(thetaRad));
  return r * r * (thetaRad - Math.sin(thetaRad) * Math.cos(thetaRad));
}

export function crossSection(beltWidthMm: number, troughDeg: number, surchargeDeg: number): CrossSection {
  const b = loadedWidthMm(beltWidthMm);
  const lambda = rad(troughDeg);
  const roll = b / (1 + 2 * Math.cos(lambda));
  const trapezoid = ((roll + b) / 2) * roll * Math.sin(lambda);
  const surcharge = segmentArea(b, rad(surchargeDeg));
  return {
    loadedWidthMm: b,
    rollLengthMm: roll,
    trapezoidMm2: trapezoid,
    surchargeMm2: surcharge,
    areaMm2: trapezoid + surcharge,
    troughDepthMm: roll * Math.sin(lambda),
  };
}

/** Inclination factor k of the capacity (named default cos(inclination)). */
export const inclinationFactor = (inclinationDeg: number): number => Math.cos(rad(inclinationDeg));

export interface Capacity {
  readonly areaM2: number;
  readonly volumeM3h: number;
  readonly tph: number;
  readonly massPerMetreKg: number;
  readonly k: number;
}

/** Capacity at the steepest inclination `inclinationDeg`; `massPerMetreKg` is the load per metre of belt A rho. */
export function capacity(section: CrossSection, speedMs: number, densityKgM3: number, inclinationDeg: number): Capacity {
  const areaM2 = section.areaMm2 * 1e-6;
  const k = inclinationFactor(inclinationDeg);
  const massPerMetreKg = areaM2 * densityKgM3;
  return { areaM2, volumeM3h: 3600 * areaM2 * speedMs * k, tph: 3.6 * massPerMetreKg * speedMs * k, massPerMetreKg, k };
}

/** Belt mass per metre, kg/m: a named default of 11 kg/m2 of belt (steel-cord and fabric belts of 10 to 20 mm). */
export const BELT_KG_M2 = 11;
export const beltMassPerMetreKg = (beltWidthMm: number): number => (BELT_KG_M2 * beltWidthMm) / 1000;

/** Smallest concave (sag) radius that keeps the belt on the idlers under tension `tensionN`: R = T / (q g cos(slope)), q = belt + load per metre, kg/m (lift-off condition). */
export const minConcaveRadiusMm = (tensionN: number, massPerMetreKg: number, slopeDeg: number): number =>
  (1000 * tensionN) / (massPerMetreKg * GRAVITY_M_S2 * Math.cos(rad(slopeDeg)));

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
  /** Whether the load leaves at the belt tangent point (v^2 / (g R) >= cos(slope)) rather than after wrapping the pulley. */
  readonly tangentRelease: boolean;
}

/**
 * The stream leaving the head pulley, down to the level `targetYMm` (relative to the pulley centre, below the release point).
 * @invariant landing speed^2 = v^2 + 2 g (release height - target height); the release point lies on the pulley circle; sampled `samples` points from release to landing, uniform in time
 */
export function trajectory(speedMs: number, pulleyRadiusMm: number, slopeDeg: number, targetYMm: number, samples = 24): Trajectory | null {
  const radius = pulleyRadiusMm / 1000;
  const slope = rad(slopeDeg);
  const ratio = (speedMs * speedMs) / (GRAVITY_M_S2 * radius);
  const tangent = Math.cos(-slope) <= ratio;
  const theta = tangent ? -slope : Math.acos(ratio);
  const x0 = radius * Math.sin(theta);
  const y0 = radius * Math.cos(theta);
  const vx = speedMs * Math.cos(theta);
  const vy = -speedMs * Math.sin(theta);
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
    points,
    landing: { ...at(total), speedMs: Math.hypot(vx, landingVy), angleDeg: (Math.atan2(-landingVy, vx) * 180) / Math.PI },
    tangentRelease: tangent,
  };
}

/**
 * Estimated drive power, kW: the simplified DIN 22101 / ISO 5048 main resistance with a constant artificial friction factor f = 0.03 over the belt, idlers and load, plus the lifting power of the load,
 * divided by a drive efficiency of 0.9. A named estimate for a first drive size, not a design.
 */
export const DRIVE_FRICTION_FACTOR = 0.03;
export const DRIVE_EFFICIENCY = 0.9;
export function estimateDriveKw(lengthM: number, riseM: number, speedMs: number, beltKgPerM: number, loadKgPerM: number): number {
  const friction = DRIVE_FRICTION_FACTOR * GRAVITY_M_S2 * lengthM * (2 * beltKgPerM + loadKgPerM) * speedMs;
  const lift = loadKgPerM * speedMs * GRAVITY_M_S2 * riseM;
  return Math.max(0, (friction + lift) / 1000 / DRIVE_EFFICIENCY);
}
