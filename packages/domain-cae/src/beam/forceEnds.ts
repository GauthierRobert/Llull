/**
 * End values of a beam element from its mean by statics (05 §13.x). Along an element (t from its low end, length L) with the known loads inside it, the section force F = (N, V1, V2)
 * obeys dF/dt = -q (q the body force per length) and jumps by -P at a point load P; the moment M = (T, M1, M2) obeys dM/dt = -axis x F = (0, V2, -V1) and jumps by -M_ext at a point moment.
 * The element mean F_mean (from the integrated stresses) fixes the one unknown, F at the low end: F_low = F_mean - mean(G) with G the known variation since the low end; the moments
 * follow by integrating F. Without loads inside, F is constant and M linear: the mean +- slope x L / 2.
 */

import type { SectionComponents } from './sectionMeans';

export interface InnerLoads {
  /** Body force per unit length as (N, V1, V2) components, applied on the whole element. */
  readonly body: readonly [number, number, number];
  /** Point loads strictly inside the element: position `a` from the low end, force (N, V1, V2) and moment (T, M1, M2) components. */
  readonly points: readonly {
    readonly a: number;
    readonly force: readonly [number, number, number];
    readonly moment: readonly [number, number, number];
  }[];
}

const sum3 = (parts: readonly (readonly [number, number, number])[]): [number, number, number] =>
  parts.reduce<[number, number, number]>((all, part) => [all[0] + part[0], all[1] + part[1], all[2] + part[2]], [0, 0, 0]);
const scale3 = (a: readonly [number, number, number], k: number): [number, number, number] => [a[0] * k, a[1] * k, a[2] * k];

/**
 * `low` and `high`: the values just inside the element at its low-axis-position and high-axis-position ends.
 * @invariant with no inner loads: F constant = the mean, M = mean -+ (0, V2, -V1) L / 2
 */
export function endsByStatics(
  mean: SectionComponents,
  length: number,
  loads: InnerLoads,
): { readonly low: SectionComponents; readonly high: SectionComponents } {
  const L = length;
  const [mn, m1, m2, mt, mm1, mm2] = mean;
  const body = loads.body;
  // mean and end value of the known variation G(t) = -q t - sum P [t > a]
  const meanG = sum3([scale3(body, -L / 2), ...loads.points.map((p) => scale3(p.force, -(L - p.a) / L))]);
  const endG = sum3([scale3(body, -L), ...loads.points.map((p) => scale3(p.force, -1))]);
  const low = [mn - meanG[0], m1 - meanG[1], m2 - meanG[2]] as const;
  // integral of F from the low end: I_mean = mean over t of the integral, J = the integral over the whole element
  const meanH = sum3([scale3(body, -(L * L) / 6), ...loads.points.map((p) => scale3(p.force, -((L - p.a) * (L - p.a)) / (2 * L)))]);
  const wholeH = sum3([scale3(body, -(L * L) / 2), ...loads.points.map((p) => scale3(p.force, -(L - p.a)))]);
  const meanI = [low[0] * (L / 2) + meanH[0], low[1] * (L / 2) + meanH[1], low[2] * (L / 2) + meanH[2]] as const;
  const wholeJ = [low[0] * L + wholeH[0], low[1] * L + wholeH[1], low[2] * L + wholeH[2]] as const;
  const pointMoment = sum3(loads.points.map((p) => p.moment));
  const meanMoment = sum3(loads.points.map((p) => scale3(p.moment, (L - p.a) / L)));
  // M_low = M_mean + axis x I_mean + mean over t of (sum M_ext [t > a]); axis x (N, V1, V2) = (0, -V2, V1) in (T, M1, M2)
  const mLow: [number, number, number] = [mt + meanMoment[0], mm1 - meanI[2] + meanMoment[1], mm2 + meanI[1] + meanMoment[2]];
  const mHigh: [number, number, number] = [
    mLow[0] - pointMoment[0],
    mLow[1] + wholeJ[2] - pointMoment[1],
    mLow[2] - wholeJ[1] - pointMoment[2],
  ];
  return {
    low: [low[0], low[1], low[2], mLow[0], mLow[1], mLow[2]],
    high: [low[0] + endG[0], low[1] + endG[1], low[2] + endG[2], mHigh[0], mHigh[1], mHigh[2]],
  };
}
