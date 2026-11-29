/**
 * Seeded generator for reproducible placement (RV1 RV-M8 scatter): xoshiro128** (Blackman and Vigna) whose four state words come from splitmix32 of a
 * u32 seed. Integer arithmetic only (`Math.imul`, shifts), so a seed gives the same stream on every engine.
 */

export interface SeededRandom {
  /** Next 32 random bits as an unsigned integer. */
  nextU32(): number;
  /** Next uniform number in [0, 1): a u32 over 2^32 (exact). */
  next(): number;
}

const rotl = (x: number, k: number): number => (x << k) | (x >>> (32 - k));

/** splitmix32 stream of `seed`: the generator that fills the xoshiro state. */
function splitmix32(seed: number): () => number {
  let a = seed | 0;
  return (): number => {
    a = (a + 0x9e3779b9) | 0;
    let z = a;
    z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
    z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
    return (z ^ (z >>> 16)) >>> 0;
  };
}

/**
 * Generator seeded with the u32 `seed`.
 * @invariant the same seed gives the same sequence; the state is never all zero
 */
export function createSeededRandom(seed: number): SeededRandom {
  const fill = splitmix32(seed >>> 0);
  let s0 = fill() | 0;
  let s1 = fill() | 0;
  let s2 = fill() | 0;
  let s3 = fill() | 0;
  if ((s0 | s1 | s2 | s3) === 0) s0 = 1;
  const nextU32 = (): number => {
    const result = Math.imul(rotl(Math.imul(s1, 5), 7), 9) >>> 0;
    const t = s1 << 9;
    s2 ^= s0;
    s3 ^= s1;
    s1 ^= s2;
    s0 ^= s3;
    s2 ^= t;
    s3 = rotl(s3, 11);
    return result;
  };
  return { nextU32, next: (): number => nextU32() / 4294967296 };
}
