/**
 * Closed forms of the anchor bolt check (S3P-EQP-06): demand per bolt from the bolt pattern about its centroid, steel and concrete capacities after ACI 318M-14 chapter 17
 * (cast-in headed bolts, factored loads), base plate bearing area and cantilever thickness after ACI 318-19 22.8.3 / AISC Design Guide 1. The clauses are sources G3..G5 of
 * docs/plant/12-smart3d-parity/validation/sources.md: grade B (recalled, the licensed text is not held), every answer is flagged unverified and review required. Units: mm, N, MPa.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { pow } from '@lib/pow';

export const ANCHOR_SOURCE =
  'ACI 318M-14 chapter 17: Nsa = Ase futa with futa <= min(1.9 fya, 860 MPa) (17.4.1.2, phi 0.75); Nb = kc sqrt(fc) hef^1.5, kc 10 cast-in (17.4.2.2.1); group Ncbg = ANc / ANco Nb, ANco = 9 hef^2, ANc clipped to the concrete (17.4.2.1, phi 0.70 condition B, cracked, psi 1); ' +
  'Npn = 8 Abrg fc (17.4.3.4); side-face blowout Nsb = 13 ca1 sqrt(Abrg) sqrt(fc) when hef > 2.5 ca1 (17.4.4); Vsa = 0.6 Ase futa, x 0.80 on a grout pad (17.5.1.2b, 17.5.1.3, phi 0.65); ' +
  'Vb = min(0.6 (le / da)^0.2 sqrt(da) sqrt(fc) c1^1.5, 3.7 sqrt(fc) c1^1.5) (17.5.2.2), AVc / AVco with AVco = 4.5 c1^2 and the member thickness (17.5.2.1, phi 0.70); pry-out Vcp = kcp Ncbg, kcp 1 (hef < 65 mm) or 2 (17.5.3); ' +
  'interaction 1.2 (17.6.3); ISO 898-1 stress area As = pi / 4 (d - 0.9382 p)^2; bearing phi 0.65 x 0.85 fc (ACI 318-19 22.8.3.2), plate thickness t = l sqrt(2 fp / (0.9 Fy)) (AISC DG1 3rd ed. 3.1.2). Sources G3, G4, G5 of docs/plant/12-smart3d-parity/validation/sources.md: grade B, unverified';

/** ISO 261 coarse thread pitch of the common bolt diameters, mm. */
const COARSE_PITCH: ReadonlyMap<number, number> = new Map([
  [10, 1.5],
  [12, 1.75],
  [16, 2],
  [20, 2.5],
  [24, 3],
  [30, 3.5],
  [36, 4],
  [42, 4.5],
  [48, 5],
  [56, 5.5],
  [64, 6],
]);

/** Tensile stress area of the thread, mm2: the ISO 898-1 form; null when the pitch is neither given nor the coarse one of a standard diameter. */
export function stressAreaMm2(diameterMm: number, pitchMm: number | undefined): number | null {
  const pitch = pitchMm ?? COARSE_PITCH.get(diameterMm);
  return pitch === undefined ? null : (Math.PI / 4) * (diameterMm - 0.9382 * pitch) ** 2;
}

export interface BoltDemand {
  readonly x: number;
  readonly y: number;
  readonly tensionN: number;
  readonly shearN: number;
}

/**
 * Tension and shear per bolt: elastic pattern about the CENTROID of the bolts, the dead load shared equally against the overturning tension, uplift shared equally, horizontal force shared equally.
 * @invariant moments act in either sense (the worst of both is taken per axis), tension never below 0; friction under the plate is not credited
 */
export function boltDemands(
  bolts: ReadonlyArray<readonly [number, number]>,
  loads: { weightN: number; upliftN: number; horizontalN: number; momentXNmm: number; momentYNmm: number },
): BoltDemand[] {
  const n = bolts.length;
  const [cx, cy] = [bolts.reduce((sum, bolt) => sum + bolt[0], 0) / n, bolts.reduce((sum, bolt) => sum + bolt[1], 0) / n];
  const sumX2 = bolts.reduce((sum, bolt) => sum + (bolt[0] - cx) * (bolt[0] - cx), 0);
  const sumY2 = bolts.reduce((sum, bolt) => sum + (bolt[1] - cy) * (bolt[1] - cy), 0);
  return bolts.map(([x, y]) => {
    const overturning =
      (sumY2 > 1e-9 ? (Math.abs(loads.momentXNmm) * Math.abs(y - cy)) / sumY2 : 0) +
      (sumX2 > 1e-9 ? (Math.abs(loads.momentYNmm) * Math.abs(x - cx)) / sumX2 : 0);
    return { x, y, tensionN: Math.max(0, overturning + loads.upliftN / n - loads.weightN / n), shearN: loads.horizontalN / n };
  });
}

type Point = readonly [number, number];

/** Area of a simple polygon, mm2. */
export const polygonArea = (points: readonly Point[]): number =>
  Math.abs(
    points.reduce(
      (sum, point, k) =>
        sum + point[0] * (points[(k + 1) % points.length] as Point)[1] - (points[(k + 1) % points.length] as Point)[0] * point[1],
      0,
    ),
  ) / 2;

/** `subject` clipped to the convex counter-clockwise `clip` polygon (Sutherland-Hodgman). */
export function clipToConvex(subject: readonly Point[], clip: readonly Point[]): Point[] {
  let output: Point[] = [...subject];
  for (let k = 0; k < clip.length && output.length > 0; k++) {
    const [a, b] = [clip[k] as Point, clip[(k + 1) % clip.length] as Point];
    const side = (p: Point): number => (b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]);
    const input = output;
    output = [];
    input.forEach((current, index) => {
      const previous = input[(index + input.length - 1) % input.length] as Point;
      const [sc, sp] = [side(current), side(previous)];
      if (sc >= 0) {
        if (sp < 0) output.push(cross(previous, current, sp, sc));
        output.push(current);
      } else if (sp >= 0) output.push(cross(previous, current, sp, sc));
    });
  }
  return output;
}

const cross = (p: Point, q: Point, sp: number, sc: number): Point => {
  const t = sp / (sp - sc);
  return [p[0] + t * (q[0] - p[0]), p[1] + t * (q[1] - p[1])];
};

/** Distance from `point` to the nearest edge of the convex counter-clockwise `outline` (negative outside), mm. */
export function edgeDistance(point: Point, outline: readonly Point[]): number {
  return minOf(
    outline.map((a, k) => {
      const b = outline[(k + 1) % outline.length] as Point;
      return ((b[0] - a[0]) * (point[1] - a[1]) - (b[1] - a[1]) * (point[0] - a[0])) / Math.hypot(b[0] - a[0], b[1] - a[1]);
    }),
  );
}

/** Basic concrete breakout strength of one cast-in anchor in tension, N (kc 10, lambda 1). */
export const basicBreakoutN = (fcMpa: number, embedmentMm: number): number => 10 * Math.sqrt(fcMpa) * pow(embedmentMm, 1.5);

/**
 * Group breakout strength: the projected area of the bolts (1.5 hef beyond the outer bolts each way) clipped to the real concrete outline, over 9 hef^2 per anchor, times Nb.
 * `kcp` x this is the pry-out strength of the same group (17.5.3).
 */
export function groupBreakoutN(bolts: readonly Point[], embedmentMm: number, outline: readonly Point[], fcMpa: number): number {
  const reach = 1.5 * embedmentMm;
  const [x0, x1] = [minOf(bolts.map((bolt) => bolt[0])) - reach, maxOf(bolts.map((bolt) => bolt[0])) + reach];
  const [y0, y1] = [minOf(bolts.map((bolt) => bolt[1])) - reach, maxOf(bolts.map((bolt) => bolt[1])) + reach];
  const area = polygonArea(
    clipToConvex(
      [
        [x0, y0],
        [x1, y0],
        [x1, y1],
        [x0, y1],
      ],
      outline,
    ),
  );
  const single = 9 * embedmentMm * embedmentMm;
  return (Math.min(area, bolts.length * single) / single) * basicBreakoutN(fcMpa, embedmentMm);
}

/** Pry-out factor kcp (17.5.3). */
export const pryoutFactor = (embedmentMm: number): number => (embedmentMm < 65 ? 1 : 2);

/** Side-face blowout strength of one headed anchor close to an edge ca1 (17.4.4), N; null when hef <= 2.5 ca1 (not applicable). */
export function sideFaceBlowoutN(embedmentMm: number, edgeMm: number, headAreaMm2: number, fcMpa: number): number | null {
  return embedmentMm > 2.5 * edgeMm ? 13 * edgeMm * Math.sqrt(headAreaMm2) * Math.sqrt(fcMpa) : null;
}

/**
 * Basic concrete breakout strength of one anchor in shear toward an edge at c1 (17.5.2.2): the smaller of the two forms (le = min(hef, 8 da)), times AVc / AVco
 * with AVco = 4.5 c1^2 and AVc limited by the member thickness (width 3 c1 assumed available along the edge).
 */
export function shearBreakoutN(diameterMm: number, embedmentMm: number, edgeMm: number, fcMpa: number, thicknessMm: number): number {
  const le = Math.min(embedmentMm, 8 * diameterMm);
  const vb = Math.min(
    0.6 * pow(le / diameterMm, 0.2) * Math.sqrt(diameterMm) * Math.sqrt(fcMpa) * pow(edgeMm, 1.5),
    3.7 * Math.sqrt(fcMpa) * pow(edgeMm, 1.5),
  );
  return vb * (Math.min(1.5 * edgeMm, thicknessMm) / (1.5 * edgeMm));
}

/** Ultimate strength used for steel capacities: futa <= min(1.9 fya, 860 MPa) (17.4.1.2); the 1.9 fya cap needs the yield strength. */
export const steelStrengthMpa = (ultimateMpa: number, yieldMpa: number | undefined): number =>
  Math.min(ultimateMpa, 860, yieldMpa === undefined ? Infinity : 1.9 * yieldMpa);

/** Base plate under one support: bearing area from the concrete, then the cantilever thickness. Sizes round up to 10 mm. */
export function basePlateOf(
  loadN: number,
  supportMm: number,
  fcMpa: number,
  yieldMpa: number,
): { sideMm: number; thicknessMm: number; bearingMpa: number } {
  const required = loadN / (0.65 * 0.85 * fcMpa);
  const side = Math.max(Math.ceil(Math.sqrt(required) / 10) * 10, Math.ceil((supportMm + 50) / 10) * 10);
  const bearing = loadN / (side * side);
  const cantilever = Math.max((side - 0.95 * supportMm) / 2, (side - 0.8 * supportMm) / 2);
  const thickness = Math.ceil(cantilever * Math.sqrt((2 * bearing) / (0.9 * yieldMpa)) * 10) / 10;
  return { sideMm: side, thicknessMm: thickness, bearingMpa: bearing };
}
