/** lib/seededRandom: xoshiro128** from splitmix32 of a u32 seed. */
import { describe, expect, it } from 'vitest';
import { createSeededRandom } from '@lib/seededRandom';

describe('seededRandom', () => {
  it('repeats a seed and separates different seeds', () => {
    const draw = (seed: number): number[] => {
      const random = createSeededRandom(seed);
      return Array.from({ length: 8 }, () => random.nextU32());
    };
    expect(draw(42)).toEqual(draw(42));
    expect(draw(42)).not.toEqual(draw(43));
    expect(draw(0)).not.toEqual(draw(1));
  });

  it('has pinned first outputs (bit-identical on every engine)', () => {
    const random = createSeededRandom(1);
    expect(Array.from({ length: 4 }, () => random.nextU32())).toEqual(PINNED);
  });

  it('draws uniform numbers in [0, 1) with a mean near one half', () => {
    const random = createSeededRandom(7);
    let sum = 0;
    for (let i = 0; i < 20000; i += 1) {
      const u = random.next();
      expect(u).toBeGreaterThanOrEqual(0);
      expect(u).toBeLessThan(1);
      sum += u;
    }
    expect(sum / 20000).toBeGreaterThan(0.49);
    expect(sum / 20000).toBeLessThan(0.51);
  });

  it('accepts the whole u32 range', () => {
    expect(() => createSeededRandom(4294967295).next()).not.toThrow();
  });
});

const PINNED = [2442144158, 3238099751, 3819917871, 2104621829];
