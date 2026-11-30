import { describe, expect, it } from 'vitest';
import { compactHiddenTriangles, hiddenKey, hiddenMemberIds } from '@ui/viewport/3d/links/tileMembers';

describe('hiddenMemberIds', () => {
  const order = ['a', 'b', 'c', 'd'];

  it('maps hidden entity ids to their position in the main component order', () => {
    expect([...hiddenMemberIds(order, ['c', 'a'])].sort()).toEqual([0, 2]);
  });

  it('ignores unknown ids and is empty without a component or a hidden list', () => {
    expect(hiddenMemberIds(order, ['zzz']).size).toBe(0);
    expect(hiddenMemberIds(undefined, ['a']).size).toBe(0);
    expect(hiddenMemberIds(order, undefined).size).toBe(0);
    expect(hiddenMemberIds(order, []).size).toBe(0);
  });

  it('keys a set independently of insertion order', () => {
    expect(hiddenKey(new Set([3, 1, 2]))).toBe('1,2,3');
    expect(hiddenKey(new Set())).toBe('');
  });
});

describe('compactHiddenTriangles', () => {
  // one triangle per member: vertices 0..2 member 0, 3..5 member 1, 6..8 member 2
  const indices = new Uint32Array([0, 1, 2, 3, 4, 5, 6, 7, 8]);
  const members = new Uint32Array([0, 0, 0, 1, 1, 1, 2, 2, 2]);
  const run = (m: Uint32Array | undefined, hidden: number[]): number[] => {
    const out = new Uint32Array(indices.length);
    return [...out.subarray(0, compactHiddenTriangles(indices, m, new Set(hidden), out))];
  };

  it('drops the triangles of hidden members and keeps the others in order', () => {
    expect(run(members, [1])).toEqual([0, 1, 2, 6, 7, 8]);
    expect(run(members, [0, 2])).toEqual([3, 4, 5]);
    expect(run(members, [0, 1, 2])).toEqual([]);
  });

  it('keeps everything when nothing matches or the tile has no member channel', () => {
    expect(run(members, [])).toEqual([...indices]);
    expect(run(members, [9])).toEqual([...indices]);
    expect(run(undefined, [1])).toEqual([...indices]);
  });

  it('never hides a vertex without a member (the 0xffffffff sentinel)', () => {
    const sentinel = new Uint32Array([0xffffffff, 0xffffffff, 0xffffffff]);
    const out = new Uint32Array(3);
    expect(compactHiddenTriangles(new Uint32Array([0, 1, 2]), sentinel, new Set([0]), out)).toBe(3);
  });
});
