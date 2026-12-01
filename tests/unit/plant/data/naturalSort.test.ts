/** naturalCompare keeps the order of the chunk-wise reference (digit runs as integers, then code points). */

import { describe, expect, it } from 'vitest';
import { naturalCompare } from '@aec/plant/data/naturalSort';
import { ifcGuid } from '@lib/ifcGuid';

const CHUNK = /(\d+)|(\D+)/g;

function referenceCompare(a: string, b: string): number {
  const left = a.match(CHUNK) ?? [];
  const right = b.match(CHUNK) ?? [];
  for (let index = 0; index < Math.min(left.length, right.length); index += 1) {
    const x = left[index] as string;
    const y = right[index] as string;
    if (x === y) continue;
    if (/^\d/.test(x) && /^\d/.test(y)) {
      const delta = BigInt(x) - BigInt(y);
      if (delta !== 0n) return delta < 0n ? -1 : 1;
      if (x.length !== y.length) return x.length < y.length ? -1 : 1;
    } else return x < y ? -1 : 1;
  }
  return left.length === right.length ? 0 : left.length < right.length ? -1 : 1;
}

describe('naturalCompare', () => {
  it('orders P-2 before P-10 and zero-padded numbers by value then length', () => {
    expect(naturalCompare('P-2', 'P-10')).toBe(-1);
    expect(naturalCompare('P-010', 'P-10')).toBe(1);
    expect(naturalCompare('P-10', 'P-10')).toBe(0);
    expect(naturalCompare('', 'A')).toBe(-1);
  });

  it('matches the reference on every pair of a mixed corpus', () => {
    const corpus = [
      '',
      'A',
      'AB',
      'A1',
      'A01',
      'A001',
      'A10',
      'A2',
      'P-1001',
      'P-1001a',
      'P-0',
      'P-00',
      '12',
      '012',
      '1a2',
      '1a10',
      '-',
      '--1',
      'é1',
      '9',
      '10',
      'a',
      'B',
      '9007199254740992',
      '9007199254740993',
      'A0000000000000000000000001',
      'A000000000000000000000001',
      '\u0663',
      '\u0661\u0662',
      '\u{1F600}1',
      '\u{1F600}10',
      '\u00a01',
      'x\u00a02',
    ];
    for (const a of corpus) for (const b of corpus) expect(naturalCompare(a, b), `${a} vs ${b}`).toBe(referenceCompare(a, b));
  });
});

describe('ifcGuid', () => {
  it('is 22 characters and stable', () => {
    expect(ifcGuid('project')).toHaveLength(22);
    expect(ifcGuid('project')).toBe(ifcGuid('project'));
    expect(ifcGuid('project')).not.toBe(ifcGuid('site'));
  });
});
