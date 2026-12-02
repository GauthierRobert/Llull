/**
 * Closed forms of the anchor bolt check (S3P-EQP-06): demand per bolt from the bolt pattern, steel and concrete capacities after ACI 318M-14 chapter 17 (cast-in headed bolts),
 * base plate bearing area and cantilever thickness after ACI 318-19 22.8.3 / AISC Design Guide 1. The standard is NOT in validation/sources.md: results are grade B
 * (from the published clauses, not checked against the licensed text) and every answer is flagged unverified and review required. Units: mm, N, MPa.
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { pow } from '@lib/pow';

export const ANCHOR_SOURCE =
  'ACI 318M-14 chapter 17: Nsa = Ase futa (17.4.1.2, phi 0.75), Nb = kc sqrt(fc) hef^1.5 with kc 10 cast-in (17.4.2.2.1), group Ncbg = ANc / ANco Nb with ANco = 9 hef^2 (17.4.2.1, phi 0.70 condition B, cracked psi 1), ' +
  'Npn = 8 Abrg fc (17.4.3.4), Vsa = 0.6 Ase futa (17.5.1.2b, phi 0.65), Vb = 0.6 (le / da)^0.2 sqrt(da) sqrt(fc) c1^1.5 (17.7.2.2.1, phi 0.70), interaction 1.2 (17.8.3); ISO 898-1 stress area ' +
  'As = pi / 4 (d - 0.9382 p)^2; bearing phi 0.65 x 0.85 fc (ACI 318-19 22.8.3.2), plate thickness t = l sqrt(2 fp / (0.9 Fy)) (AISC DG1 3rd ed. 3.1.2). Sources G3, G4, G5 of docs/plant/12-smart3d-parity/validation/sources.md: grade B, unverified';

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
 * Tension and shear per bolt: elastic pattern, the dead load shared equally against the overturning tension, uplift shared equally, horizontal force shared equally.
 * @invariant moments act in either sense (the worst of both is taken per axis), tension never below 0; friction under the plate is not credited
 */
export function boltDemands(
  bolts: ReadonlyArray<readonly [number, number]>,
  loads: { weightN: number; upliftN: number; horizontalN: number; momentXNmm: number; momentYNmm: number },
): BoltDemand[] {
  const n = bolts.length;
  const sumX2 = bolts.reduce((sum, bolt) => sum + bolt[0] * bolt[0], 0);
  const sumY2 = bolts.reduce((sum, bolt) => sum + bolt[1] * bolt[1], 0);
  return bolts.map(([x, y]) => {
    const overturning =
      (sumY2 > 0 ? (Math.abs(loads.momentXNmm) * Math.abs(y)) / sumY2 : 0) +
      (sumX2 > 0 ? (Math.abs(loads.momentYNmm) * Math.abs(x)) / sumX2 : 0);
    return { x, y, tensionN: Math.max(0, overturning + loads.upliftN / n - loads.weightN / n), shearN: loads.horizontalN / n };
  });
}

/** Basic concrete breakout strength of one cast-in anchor in tension, N (kc 10, lambda 1). */
export const basicBreakoutN = (fcMpa: number, embedmentMm: number): number => 10 * Math.sqrt(fcMpa) * pow(embedmentMm, 1.5);

/** Group breakout strength: projected area of the bolt group (3 hef beyond the outer bolts, clipped to the concrete plan) over 9 hef^2 per anchor, times Nb. */
export function groupBreakoutN(
  bolts: ReadonlyArray<readonly [number, number]>,
  embedmentMm: number,
  concreteMm: readonly [number, number],
  fcMpa: number,
): number {
  const spread = (axis: 0 | 1): number => maxOf(bolts.map((bolt) => bolt[axis])) - minOf(bolts.map((bolt) => bolt[axis]));
  const reach = 3 * embedmentMm;
  const area = Math.min(spread(0) + reach, concreteMm[0]) * Math.min(spread(1) + reach, concreteMm[1]);
  const single = 9 * embedmentMm * embedmentMm;
  return (Math.min(area, bolts.length * single) / single) * basicBreakoutN(fcMpa, embedmentMm);
}

/** Basic concrete breakout strength of one anchor in shear toward an edge at c1, N (le = min(hef, 8 da)). */
export function shearBreakoutN(diameterMm: number, embedmentMm: number, edgeMm: number, fcMpa: number): number {
  const le = Math.min(embedmentMm, 8 * diameterMm);
  return 0.6 * pow(le / diameterMm, 0.2) * Math.sqrt(diameterMm) * Math.sqrt(fcMpa) * pow(edgeMm, 1.5);
}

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
