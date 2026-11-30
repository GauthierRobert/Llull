/** Seeded Gaussian noise of the flight turbulence models (13 FLT M4): draw i of stream (seed, axis) is a pure function of its arguments. */

import { boxMuller, philox4x32 } from '@lib/prng';

/** Standard normal sample of the stream (key, axis) at index `index` (`words` is a 4-word scratch buffer). */
export function gaussian(key: readonly [number, number], axis: number, index: number, words: Uint32Array): number {
  philox4x32(index >>> 0, Math.floor(index / 4294967296), axis, 0, key[0], key[1], words);
  return boxMuller(words[0] as number, words[1] as number);
}
