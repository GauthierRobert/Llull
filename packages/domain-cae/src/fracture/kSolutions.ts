/** Stress-intensity geometry factors (PHY-08 TR-FRC-10/11): K = beta * sigma * sqrt(pi a), SI lengths [m], stresses [MPa], K [MPa sqrt(m)]. */

import type { CrackGeometry } from '@core/model/durability';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { powInt } from '@lib/powInt';
import { pow } from '@lib/pow';

/** A crack in SI lengths with its K solution. */
export type SolvedGeometry =
  | { readonly kind: 'center_through'; readonly a: number; readonly W: number; readonly t: number }
  | { readonly kind: 'edge_through'; readonly a: number; readonly b: number; readonly t: number; readonly form: 'tada' | 'polynomial' }
  | {
      readonly kind: 'surface_semi_elliptical';
      readonly a: number;
      readonly c: number;
      readonly t: number;
      /** Plate HALF-width (surface crack) or plate width W (corner crack) [m]. */
      readonly b: number;
      /** Absent = tension; bending = outer-fibre bending stress. */
      readonly loading?: 'tension' | 'bending';
      /** Absent = surface crack; corner = quarter-elliptical corner crack (tension only). */
      readonly site?: 'surface' | 'corner';
    };

type Surface = Extract<SolvedGeometry, { kind: 'surface_semi_elliptical' }>;

const meters = (quantity: { readonly value: number; readonly unit: string }): number | null => {
  const converted = convertValue(quantity.value, quantity.unit, 'm');
  return isUnitFailure(converted) ? null : converted.value;
};

/** `geometry` with every length in metres, or a problem text (unit not a length, non-positive, a >= bound, a/c > 1). */
export function solvedGeometry(geometry: CrackGeometry): SolvedGeometry | string {
  const lengths = (names: readonly string[]): number[] | string => {
    const record = geometry as unknown as Record<string, { value: number; unit: string }>;
    const values: number[] = [];
    for (const name of names) {
      const quantity = record[name];
      const value = quantity === undefined ? null : meters(quantity);
      if (value === null || !Number.isFinite(value) || !(value > 0))
        return `${name} must be a length > 0 (got ${JSON.stringify(quantity)})`;
      values.push(value);
    }
    return values;
  };
  if (geometry.kind === 'center_through') {
    const found = lengths(['a', 'W', 't']);
    if (typeof found === 'string') return found;
    const [a = 0, W = 0, t = 0] = found;
    return a < W / 2 ? { kind: 'center_through', a, W, t } : 'a (half-length) must be < W/2';
  }
  if (geometry.kind === 'edge_through') {
    const found = lengths(['a', 'b', 't']);
    if (typeof found === 'string') return found;
    const [a = 0, b = 0, t = 0] = found;
    return a < b ? { kind: 'edge_through', a, b, t, form: geometry.form } : 'a must be < b';
  }
  const found = lengths(['a', 'c', 't', 'b']);
  if (typeof found === 'string') return found;
  const [a = 0, c = 0, t = 0, b = 0] = found;
  if (!(a < t)) return 'a must be < t (part-through crack)';
  const solved: Surface = {
    kind: 'surface_semi_elliptical',
    a,
    c,
    t,
    b,
    ...(geometry.kind === 'corner_quarter_elliptical' ? { site: 'corner' as const } : {}),
    ...(geometry.kind === 'surface_semi_elliptical' && geometry.loading === 'bending' ? { loading: 'bending' as const } : {}),
  };
  return surfaceProblemOf(solved, a, c) ?? solved;
}

/** Range problem of the front (a, c) in `geometry` (its t, b), or null. */
export const surfaceProblemOf = (geometry: Surface, a: number, c: number): string | null =>
  surfaceRangeProblem(a, c, geometry.t, geometry.b);

/** Published Newman-Raju range: 0 < a/t < 1, 0.2 <= a/c <= 2, c/b < 0.5 (b = plate half-width; W for a corner crack). Problem text naming the violated limit, or null. */
export function surfaceRangeProblem(a: number, c: number, t: number, b: number): string | null {
  const problems: string[] = [];
  if (!(a / t < 1)) problems.push(`a/t = ${(a / t).toPrecision(4)} must be < 1`);
  if (!(a / c >= 0.2 && a / c <= 2)) problems.push(`a/c = ${(a / c).toPrecision(4)} must be in [0.2, 2]`);
  if (!(c / b < 0.5)) problems.push(`c/b = ${(c / b).toPrecision(4)} must be < 0.5`);
  return problems.length === 0 ? null : `Newman-Raju range violated: ${problems.join('; ')}`;
}

export interface Validity {
  readonly inRange: boolean;
  readonly limits: string;
  readonly accuracy: string;
  readonly source: string;
}

const secantBeta = (a: number, W: number): number => Math.sqrt(1 / Math.cos((Math.PI * a) / W));

function tadaBeta(a: number, b: number): number {
  const x = (Math.PI * a) / (2 * b);
  return (Math.sqrt(((2 * b) / (Math.PI * a)) * Math.tan(x)) * (0.752 + 2.02 * (a / b) + 0.37 * powInt(1 - Math.sin(x), 3))) / Math.cos(x);
}

function polynomialBeta(a: number, b: number): number {
  const r = a / b;
  return 1.122 - 0.231 * r + 10.55 * r ** 2 - 21.71 * powInt(r, 3) + 30.382 * powInt(r, 4);
}

/** Newman-Raju shape factor Q: 1 + 1.464 (a/c)^1.65 (a/c <= 1), 1 + 1.464 (c/a)^1.65 (a/c > 1). */
export const newmanRajuQ = (aOverC: number): number => 1 + 1.464 * pow(aOverC <= 1 ? aOverC : 1 / aOverC, 1.65);

/** Newman-Raju F at angle phi [rad], a/c > 1 branch (c/a = 1 / aOverC). */
function newmanRajuFLong(aOverC: number, aOverT: number, cOverB: number, phi: number): number {
  const cOverA = 1 / aOverC;
  const m1 = Math.sqrt(cOverA) * (1 + 0.04 * cOverA);
  const m2 = 0.2 * powInt(cOverA, 4);
  const m3 = -0.11 * powInt(cOverA, 4);
  const g = 1 + (0.1 + 0.35 * cOverA * aOverT ** 2) * (1 - Math.sin(phi)) ** 2;
  const fPhi = pow(cOverA ** 2 * Math.sin(phi) ** 2 + Math.cos(phi) ** 2, 0.25);
  const fW = Math.sqrt(1 / Math.cos(((Math.PI * cOverB) / 2) * Math.sqrt(aOverT)));
  return (m1 + m2 * aOverT ** 2 + m3 * powInt(aOverT, 4)) * g * fPhi * fW;
}

/** Newman-Raju F at angle phi [rad] for tension (a/c <= 1 and a/c > 1 branches; grade C, OQ-FRC-01). */
export function newmanRajuF(aOverC: number, aOverT: number, cOverB: number, phi: number): number {
  if (aOverC > 1) return newmanRajuFLong(aOverC, aOverT, cOverB, phi);
  const m1 = 1.13 - 0.09 * aOverC;
  const m2 = -0.54 + 0.89 / (0.2 + aOverC);
  const m3 = 0.5 - 1 / (0.65 + aOverC) + 14 * pow(1 - aOverC, 24);
  const g = 1 + (0.1 + 0.35 * aOverT ** 2) * (1 - Math.sin(phi)) ** 2;
  const fPhi = pow(aOverC ** 2 * Math.cos(phi) ** 2 + Math.sin(phi) ** 2, 0.25);
  const fW = Math.sqrt(1 / Math.cos(((Math.PI * cOverB) / 2) * Math.sqrt(aOverT)));
  return (m1 + m2 * aOverT ** 2 + m3 * powInt(aOverT, 4)) * g * fPhi * fW;
}

/** Newman-Raju bending multiplier H at angle phi [rad]: K = H F sigma_b sqrt(pi a / Q), sigma_b = outer-fibre bending stress; a/c <= 1 and a/c > 1 (c/a) branches (grade C, OQ-FRC-01). */
export function newmanRajuH(aOverC: number, aOverT: number, phi: number): number {
  let h1: number;
  let h2: number;
  let p: number;
  if (aOverC <= 1) {
    const g1 = -1.22 - 0.12 * aOverC;
    const g2 = 0.55 - 1.05 * pow(aOverC, 0.75) + 0.47 * pow(aOverC, 1.5);
    h1 = 1 - 0.34 * aOverT - 0.11 * aOverC * aOverT;
    h2 = 1 + g1 * aOverT + g2 * aOverT ** 2;
    p = 0.2 + aOverC + 0.6 * aOverT;
  } else {
    const cOverA = 1 / aOverC;
    const g1 = -2.11 + 0.77 * cOverA;
    const g2 = 0.55 - 0.72 * pow(cOverA, 0.75) + 0.14 * pow(cOverA, 1.5);
    h1 = 1 - (0.04 + 0.41 * cOverA) * aOverT + (0.55 - 1.93 * pow(cOverA, 0.75) + 1.38 * pow(cOverA, 1.5)) * aOverT ** 2;
    h2 = 1 + g1 * aOverT + g2 * aOverT ** 2;
    p = 0.2 + cOverA + 0.6 * aOverT;
  }
  return h1 + (h2 - h1) * pow(Math.sin(phi), p);
}

/** Newman-Raju (1984) F of a quarter-elliptical corner crack in tension at angle theta [rad], a/c <= 1 and a/c > 1 (c/a) branches (f_w the 1984 polynomial in lambda = (c/W) sqrt(a/t), W the plate width; grade C, OQ-FRC-01). */
export function newmanRajuCornerF(aOverC: number, aOverT: number, cOverW: number, theta: number): number {
  const long = aOverC > 1;
  const cOverA = 1 / aOverC;
  const m1 = long ? Math.sqrt(cOverA) * (1.08 - 0.03 * cOverA) : 1.08 - 0.03 * aOverC;
  const m2 = long ? 0.375 * cOverA ** 2 : -0.44 + 1.06 / (0.3 + aOverC);
  const m3 = long ? -0.25 * cOverA ** 2 : -0.5 + 0.25 * aOverC + 14.8 * pow(1 - aOverC, 15);
  const g1 = long
    ? 1 + (0.08 * Math.sqrt(cOverA) + 0.4 * cOverA * aOverT ** 2) * powInt(1 - Math.sin(theta), 3)
    : 1 + (0.08 + 0.4 * aOverT ** 2) * powInt(1 - Math.sin(theta), 3);
  const g2 = long
    ? 1 + (0.08 * Math.sqrt(cOverA) + 0.15 * cOverA * aOverT ** 2) * powInt(1 - Math.cos(theta), 3)
    : 1 + (0.08 + 0.15 * aOverT ** 2) * powInt(1 - Math.cos(theta), 3);
  const fTheta = long
    ? pow(cOverA ** 2 * Math.sin(theta) ** 2 + Math.cos(theta) ** 2, 0.25)
    : pow(aOverC ** 2 * Math.cos(theta) ** 2 + Math.sin(theta) ** 2, 0.25);
  const lambda = cOverW * Math.sqrt(aOverT);
  const fW = 1 - 0.2 * lambda + 9.4 * lambda ** 2 - 19.4 * powInt(lambda, 3) + 27.1 * powInt(lambda, 4);
  return (m1 + m2 * aOverT ** 2 + m3 * powInt(aOverT, 4)) * g1 * g2 * fTheta * fW;
}

/** Validity of the solution for `geometry` at its current size. */
export function validityOf(geometry: SolvedGeometry): Validity {
  if (geometry.kind === 'center_through') {
    const ratio = geometry.a / geometry.W;
    return {
      inRange: ratio <= 0.4,
      limits: 'a/W <= 0.4 (a = half-length, W = full width)',
      accuracy: 'secant (Feddersen) form, a few percent',
      source: 'K = sigma sqrt(pi a) sqrt(sec(pi a / W))',
    };
  }
  if (geometry.kind === 'edge_through') {
    const ratio = geometry.a / geometry.b;
    const poly = geometry.form === 'polynomial';
    return {
      inRange: ratio <= (poly ? 0.6 : 0.9),
      limits: poly ? 'a/b <= 0.6 (polynomial)' : 'a/b <= 0.9 (Tada)',
      accuracy: '0.5 % within the limit',
      source: 'single-edge crack in tension, long plate (Tada / Paris / Irwin)',
    };
  }
  const inRange = surfaceProblemOf(geometry, geometry.a, geometry.c) === null;
  if (geometry.site === 'corner')
    return {
      inRange,
      limits: '0 < a/t < 1, 0.2 <= a/c <= 2, c/W < 0.5, 0 <= theta <= 90 deg (W = plate width, entered as b)',
      accuracy: 'Newman-Raju 1984 corner crack; transcription unconfirmed (grade C), indicative only',
      source: 'Newman & Raju, NASA TM-85793 (1984), quarter-elliptical corner crack, remote tension',
    };
  const bending = geometry.loading === 'bending';
  return {
    inRange,
    limits: '0 < a/t < 1, 0.2 <= a/c <= 2, c/b < 0.5, 0 <= phi <= 180 deg (b = plate half-width)',
    accuracy:
      'Newman-Raju 1981: about 5 % of the 3D FE solutions for a/t <= 0.8 (not stated above 0.8: treat as less accurate); transcription unconfirmed (grade C), indicative only',
    source: `Newman & Raju, NASA TM-83200 / Eng. Fract. Mech. 15 (1981), semi-elliptical surface crack, remote ${bending ? 'bending (K = H F sigma_b sqrt(pi a / Q), sigma_b the outer-fibre stress)' : 'tension'}`,
  };
}

/** beta of K = beta sigma sqrt(pi a) (surface crack: at the deepest point, phi 90 deg, unless `phi` is given). */
export function betaOf(geometry: SolvedGeometry, phi = Math.PI / 2): number {
  if (geometry.kind === 'center_through') return secantBeta(geometry.a, geometry.W);
  if (geometry.kind === 'edge_through')
    return geometry.form === 'tada' ? tadaBeta(geometry.a, geometry.b) : polynomialBeta(geometry.a, geometry.b);
  return surfaceBeta(geometry, geometry.a, geometry.c, phi);
}

/**
 * beta at (a, c) along the front of a surface or corner crack at `phi` [rad] (a/c must be in the validity range).
 * @invariant tension: F / sqrt(Q); bending: H F / sqrt(Q) (stress = outer-fibre bending stress); corner: corner F / sqrt(Q)
 */
export function surfaceBeta(geometry: Surface, a: number, c: number, phi: number): number {
  const sqrtQ = Math.sqrt(newmanRajuQ(a / c));
  if (geometry.site === 'corner') return newmanRajuCornerF(a / c, a / geometry.t, c / geometry.b, phi) / sqrtQ;
  const tension = newmanRajuF(a / c, a / geometry.t, c / geometry.b, phi) / sqrtQ;
  return geometry.loading === 'bending' ? tension * newmanRajuH(a / c, a / geometry.t, phi) : tension;
}

/** The same geometry with crack size `a` [m]. */
export function withSize(geometry: SolvedGeometry, a: number): SolvedGeometry {
  return { ...geometry, a };
}

/** Largest crack size [m] the K solution covers (net section / validity bound). */
export function sizeLimit(geometry: SolvedGeometry): number {
  if (geometry.kind === 'center_through') return 0.4 * geometry.W;
  if (geometry.kind === 'edge_through') return (geometry.form === 'polynomial' ? 0.6 : 0.9) * geometry.b;
  return Math.min(geometry.t, 2 * geometry.c);
}

/** Net-section yield size [m] at stress `sigma` for yield strength `fty` (both MPa): sigma W / (W - 2a) = Fty (centre), sigma b / (b - a) (edge). */
export function netYieldSize(geometry: SolvedGeometry, sigma: number, fty: number): number | null {
  if (geometry.kind === 'center_through') return (geometry.W / 2) * (1 - sigma / fty);
  if (geometry.kind === 'edge_through') return geometry.b * (1 - sigma / fty);
  return null;
}

/** Gross stress [MPa] at which the net section yields at size `a`: Fty (1 - 2a/W) (centre), Fty (1 - a/b) (edge); null for a surface crack. */
export function netYieldStress(geometry: SolvedGeometry, a: number, fty: number): number | null {
  if (geometry.kind === 'center_through') return fty * (1 - (2 * a) / geometry.W);
  if (geometry.kind === 'edge_through') return fty * (1 - a / geometry.b);
  return null;
}

/** beta used for fracture checks: the through-crack beta, or for a surface crack the larger of the surface point (phi 0) and the deepest point (phi 90 deg). */
export const governingBeta = (geometry: SolvedGeometry): number =>
  geometry.kind === 'surface_semi_elliptical' ? Math.max(betaOf(geometry, 0), betaOf(geometry)) : betaOf(geometry);

/** K [MPa sqrt(m)] at crack size `a` for gross stress `sigma` [MPa] (surface cracks: larger of phi 0 and 90 deg). */
export const stressIntensityAt = (geometry: SolvedGeometry, a: number, sigma: number): number =>
  governingBeta(withSize(geometry, a)) * sigma * Math.sqrt(Math.PI * a);
