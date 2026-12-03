/**
 * Equipment protection levels and types of protection (IEC 60079-0 / 60079-14 equipment selection). A zone needs an EPL: gas zone 0 / 1 / 2 -> Ga / Gb / Gc, dust zone 20 / 21 / 22 -> Da / Db / Dc;
 * a better level (a lower number) is always acceptable. A type of protection reaches a level per atmosphere (see REACH).
 * @invariant levels are ranks 1 (a) .. 3 (c); a rating never gets a better level than its category claims or than its best type of protection reaches
 */

import { minOf } from '@lib/arrayExtrema';
import type { Hazard, ProtectionType } from './model';

export type Atmosphere = 'G' | 'D';

/** Rank (1 = a, 2 = b, 3 = c) a type of protection reaches in each atmosphere it is for (IEC 60079-14 / -0, -11, -18, -2, -31): intrinsic safety and encapsulation serve gas and dust alike. */
const REACH: Readonly<Record<ProtectionType, Readonly<Partial<Record<Atmosphere, 1 | 2 | 3>>>>> = {
  d: { G: 2 },
  e: { G: 2 },
  ia: { G: 1, D: 1 },
  ib: { G: 2, D: 2 },
  ic: { G: 3, D: 3 },
  ma: { G: 1, D: 1 },
  mb: { G: 2, D: 2 },
  mc: { G: 3, D: 3 },
  o: { G: 2 },
  px: { G: 2, D: 2 },
  py: { G: 2, D: 2 },
  pz: { G: 3, D: 3 },
  q: { G: 2 },
  ec: { G: 3 },
  ta: { D: 1 },
  tb: { D: 2 },
  tc: { D: 3 },
};

const LETTER = ['', 'a', 'b', 'c'] as const;

export const atmosphereOf = (hazard: Hazard): Atmosphere => (hazard.zone >= 20 ? 'D' : 'G');

/** Rank of the level the zone needs: 0 / 20 -> 1, 1 / 21 -> 2, 2 / 22 -> 3. */
export const requiredRank = (hazard: Hazard): 1 | 2 | 3 => (hazard.zone % 10 === 0 ? 1 : hazard.zone % 10 === 1 ? 2 : 3);

/** `Ga` .. `Dc`. */
export const eplName = (atmosphere: Atmosphere, rank: 1 | 2 | 3): string => `${atmosphere}${LETTER[rank]}`;

/** The best level the listed types of protection reach for `atmosphere`, or null when none is for it. */
export function bestReach(types: readonly ProtectionType[], atmosphere: Atmosphere): 1 | 2 | 3 | null {
  const ranks = types.flatMap((type) => {
    const rank = REACH[type][atmosphere];
    return rank === undefined ? [] : [rank];
  });
  return ranks.length === 0 ? null : (minOf(ranks) as 1 | 2 | 3);
}
