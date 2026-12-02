/**
 * Trapeze statics (TR-SVC-05, FR-SVC-11): the strut is a simply supported beam on its two rods / posts under point loads. Reactions by moments about the supports,
 * bending moment at every load (the maximum of a point-loaded beam is at a load), stress = M / S, deflection by superposition of the single-load closed form
 * delta(x) = P b x (L2 - b2 - x2) / (6 E I L) (x <= a, mirrored beyond), and the rod / post taken as the smallest catalogue row that carries the tension.
 * @invariant pure; N, mm, MPa; the strut's own weight is not in the moment or the deflection (it adds to the rod tensions only, as the VC-SVC-04 closed form does)
 */

import { maxOf } from '@lib/arrayExtrema';
import type { SupportComponent } from './model';

export interface BeamLoad {
  readonly xMm: number;
  readonly loadN: number;
}

export interface BeamResult {
  readonly reactionLeftN: number;
  readonly reactionRightN: number;
  /** Largest bending moment, N mm, and where it is, mm from the left support. */
  readonly momentNmm: number;
  readonly momentAtMm: number;
}

/** Number of stations the deflection is sampled at (the deflection curve of a point-loaded beam has one hump, so a fine grid finds its peak to far below the checks). */
const STATIONS = 2000;

export function simpleBeam(spanMm: number, loads: readonly BeamLoad[]): BeamResult {
  const total = loads.reduce((sum, load) => sum + load.loadN, 0);
  const reactionRightN = loads.reduce((sum, load) => sum + (load.loadN * load.xMm) / spanMm, 0);
  const reactionLeftN = total - reactionRightN;
  let momentNmm = 0;
  let momentAtMm = 0;
  for (const station of loads) {
    const moment =
      reactionLeftN * station.xMm -
      loads.reduce((sum, load) => sum + (load.xMm < station.xMm ? load.loadN * (station.xMm - load.xMm) : 0), 0);
    if (moment > momentNmm) {
      momentNmm = moment;
      momentAtMm = station.xMm;
    }
  }
  return { reactionLeftN, reactionRightN, momentNmm, momentAtMm };
}

/** Deflection at `xMm` from the left support of a beam `spanMm` long under `loads`, mm (E in MPa, I in mm4). */
function deflectionAt(spanMm: number, loads: readonly BeamLoad[], xMm: number, eMpa: number, inertiaMm4: number): number {
  let sum = 0;
  for (const load of loads) {
    const [a, b] = [load.xMm, spanMm - load.xMm];
    const [near, far] = xMm <= a ? [xMm, b] : [spanMm - xMm, a];
    sum += (load.loadN * far * near * (spanMm * spanMm - far * far - near * near)) / (6 * eMpa * inertiaMm4 * spanMm);
  }
  return sum;
}

/** Largest deflection of the beam, mm (downward positive). */
export function maxDeflectionMm(spanMm: number, loads: readonly BeamLoad[], eMpa: number, inertiaMm4: number): number {
  let peak = 0;
  for (let k = 1; k < STATIONS; k++) peak = Math.max(peak, deflectionAt(spanMm, loads, (spanMm * k) / STATIONS, eMpa, inertiaMm4));
  return peak;
}

export interface StrutCheck {
  /** Bending stress M / S, MPa (absent without a section modulus). */
  readonly stressMpa?: number;
  /** Governing ratio of stress / allowable stress and moment / permissible moment (absent when the row gives neither). */
  readonly utilisation?: number;
  readonly deflectionMm?: number;
  /** Span / deflection (absent when there is no deflection). */
  readonly spanOverDeflection?: number;
  /** What the row lacks to be checked in full. */
  readonly missing: readonly string[];
}

/** Stress, utilisation and deflection of a strut row under a beam result. */
export function checkStrut(row: SupportComponent, spanMm: number, loads: readonly BeamLoad[], beam: BeamResult): StrutCheck {
  const missing: string[] = [];
  const stressMpa = row.sectionModulusMm3 === undefined ? undefined : beam.momentNmm / row.sectionModulusMm3;
  if (row.sectionModulusMm3 === undefined) missing.push('sectionModulusMm3');
  const ratios: number[] = [];
  if (stressMpa !== undefined && row.allowableStressMpa !== undefined) ratios.push(stressMpa / row.allowableStressMpa);
  if (row.allowableMomentNm !== undefined) ratios.push(beam.momentNmm / 1000 / row.allowableMomentNm);
  if (ratios.length === 0) missing.push('allowableStressMpa or allowableMomentNm');
  let deflectionMm: number | undefined;
  if (row.elasticModulusMpa === undefined || row.inertiaMm4 === undefined) missing.push('elasticModulusMpa and inertiaMm4');
  else deflectionMm = maxDeflectionMm(spanMm, loads, row.elasticModulusMpa, row.inertiaMm4);
  return {
    ...(stressMpa === undefined ? {} : { stressMpa }),
    ...(ratios.length === 0 ? {} : { utilisation: maxOf(ratios) }),
    ...(deflectionMm === undefined ? {} : { deflectionMm }),
    ...(deflectionMm === undefined || deflectionMm <= 0 ? {} : { spanOverDeflection: spanMm / deflectionMm }),
    missing,
  };
}

export interface ConnectorPick {
  readonly row: SupportComponent;
  readonly catalogId: string;
  /** False when no row carries the tension within the size limit (the largest allowed one, else the largest, is returned, over its rating or its size limit). */
  readonly adequate: boolean;
  readonly fixed: boolean;
}

export interface CatalogRow {
  readonly row: SupportComponent;
  readonly catalogId: string;
}

/**
 * The rod / post row for `tensionN` on pipes up to DN `maxDn`: the named diameter when `diameter` is given (rating and size limit are then checked, not selected),
 * else the smallest rating that carries the tension among rows whose `maxPipeDn` allows the pipe.
 */
export function pickConnector(
  rows: readonly CatalogRow[],
  diameter: string | undefined,
  tensionN: number,
  maxDn: number,
): ConnectorPick | null {
  if (diameter !== undefined) {
    const named = rows.find((entry) => entry.row.diameter === diameter);
    return named === undefined ? null : { ...named, adequate: named.row.ratedLoadN >= tensionN && allowsDn(named.row, maxDn), fixed: true };
  }
  const byRating = [...rows].sort((a, b) => a.row.ratedLoadN - b.row.ratedLoadN);
  const fit = byRating.find((entry) => entry.row.ratedLoadN >= tensionN && allowsDn(entry.row, maxDn));
  const choice = fit ?? byRating.filter((entry) => allowsDn(entry.row, maxDn)).at(-1) ?? byRating.at(-1);
  return choice === undefined ? null : { ...choice, adequate: fit !== undefined, fixed: false };
}

export const allowsDn = (row: SupportComponent, dn: number): boolean => row.maxPipeDn === undefined || dn <= row.maxPipeDn;
