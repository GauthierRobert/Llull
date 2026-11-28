import { describe, expect, it } from 'vitest';
import { TileLru } from '@ui/viewport/3d/links/tileLru';

describe('TileLru', () => {
  it('evicts least recently used entries over budget, never a kept one', () => {
    const lru = new TileLru<string>(100);
    lru.add(1, 'a', 60);
    lru.add(2, 'b', 60);
    lru.add(3, 'c', 60);
    lru.touch(1);
    const removed = lru.evict(new Set([3]));
    expect(removed.map((entry) => entry.id)).toEqual([2, 1]);
    expect(lru.bytes).toBe(60);
    expect(lru.has(3)).toBe(true);
  });

  it('does nothing within budget and keeps over-budget kept entries', () => {
    const lru = new TileLru<string>(100);
    lru.add(1, 'a', 80);
    expect(lru.evict(new Set())).toEqual([]);
    lru.add(2, 'b', 80);
    expect(lru.evict(new Set([1, 2]))).toEqual([]);
    expect(lru.size).toBe(2);
  });

  it('clear returns every value', () => {
    const lru = new TileLru<string>(10);
    lru.add(1, 'a', 1);
    lru.add(1, 'a2', 2);
    expect(lru.bytes).toBe(2);
    expect(lru.clear()).toEqual(['a2']);
    expect(lru.size).toBe(0);
  });
});
