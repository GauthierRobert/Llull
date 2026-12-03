import { describe, expect, it } from 'vitest';
import { PointWelder } from '@lib/pointWelder';
import { quantizedKey } from '@lib/quantize';

/** Deterministic pseudo-random sequence (no Math.random in tests). */
function sequence(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

describe('point welder', () => {
  it('gives two points one id exactly when their quantized keys are equal', () => {
    const random = sequence(7);
    const unit = 0.01;
    const welder = new PointWelder(unit, 4);
    const idOfKey = new Map<string, number>();
    for (let i = 0; i < 5000; i++) {
      const point = [Math.round(random() * 40) * 0.005, Math.round(random() * 40) * 0.005, -Math.round(random() * 3) * 0.005];
      const id = welder.id(point[0] as number, point[1] as number, point[2] as number);
      const key = quantizedKey(point, unit);
      const known = idOfKey.get(key);
      if (known === undefined) {
        expect(id).toBe(idOfKey.size);
        idOfKey.set(key, id);
      } else expect(id).toBe(known);
    }
    expect(welder.size).toBe(idOfKey.size);
  });

  it('welds far points with a fine unit (rounded coordinates beyond int32) and keeps -0 and 0 together', () => {
    const welder = new PointWelder(1e-6);
    const far = welder.id(3e6, 1e5, 0);
    expect(welder.id(3e6 + 4e-7, 1e5, -0)).toBe(far);
    expect(welder.id(3e6 + 4.3e3, 1e5, 0)).not.toBe(far);
    expect(welder.id(3e6 + 4.294967296e3, 1e5, 0)).not.toBe(far);
    expect(welder.size).toBe(3);
  });
});
