/** `round` (domain-aec shared/numeric) uses an exact table for 10^0 … 10^12: it must stay bit-identical to the fdlibm `pow(10, n)` form (C1). */

import { describe, expect, it } from 'vitest';
import { pow } from '@lib/pow';
import { round } from '@aec/shared/numeric';

const reference = (value: number, digits: number): number => Math.round(value * pow(10, digits)) / pow(10, digits) + 0;

describe('round', () => {
  it('equals the pow form for every digit count, including the table edges and non-integer / negative counts', () => {
    const values = [
      0,
      -0,
      1,
      -1,
      0.5,
      -0.5,
      1.005,
      2.675,
      123.456789,
      -98765.4321,
      1e-9,
      1e9 + 0.123456,
      Number.MAX_SAFE_INTEGER,
      3.14159e-5,
    ];
    let state = 7;
    for (let k = 0; k < 2000; k++) {
      state = (state * 1103515245 + 12345) % 2147483648;
      values.push((state / 2147483648 - 0.5) * 1e6);
    }
    for (const digits of [-2, -1, 0, 1, 2, 3, 6, 9, 11, 12, 13, 1.5])
      for (const value of values) expect(Object.is(round(value, digits), reference(value, digits)), `${value} @ ${digits}`).toBe(true);
  });

  it('never returns -0', () => {
    expect(Object.is(round(-0.001, 2), -0)).toBe(false);
  });
});
