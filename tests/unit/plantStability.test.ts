import { describe, expect, it } from 'vitest';
import { type DrawBucket, stableBuckets, withRetiredBuckets } from '@ui/viewport/3d/plant/plantBatchPlan';
import { cameraMatrixMoved } from '@ui/viewport/3d/plant/plantCameraStore';
import { rebaseThreshold } from '@ui/viewport/3d/floatingOrigin';

const bucket = (key: string, ids: string[], impostor = false): DrawBucket => ({
  key,
  prototypeKey: key.split('|')[0] ?? '',
  materialClass: 'steel',
  lod: 1,
  ids,
  members: ids.map((_, index) => index),
  prototypes: ids.map(() => 'p'),
  ...(impostor && { impostor: true as const }),
});

describe('stableBuckets', () => {
  it('keeps the previous object of a bucket whose content did not change', () => {
    const before = [bucket('a|steel|1', ['e1', 'e2']), bucket('b|steel|1', ['e3'])];
    const next = stableBuckets(before, [bucket('a|steel|1', ['e1', 'e2']), bucket('b|steel|1', ['e3', 'e4'])]);
    expect(next[0]).toBe(before[0]);
    expect(next[1]).not.toBe(before[1]);
    expect(next[1]?.ids).toEqual(['e3', 'e4']);
  });

  it('takes the new bucket when ids, order or the impostor flag differ', () => {
    const before = [bucket('a|steel|1', ['e1', 'e2'])];
    expect(stableBuckets(before, [bucket('a|steel|1', ['e2', 'e1'])])[0]).not.toBe(before[0]);
    expect(stableBuckets(before, [bucket('a|steel|1', ['e1', 'e2'], true)])[0]).not.toBe(before[0]);
    expect(stableBuckets([], [bucket('a|steel|1', ['e1'])])[0]?.ids).toEqual(['e1']);
  });
});

describe('withRetiredBuckets', () => {
  const a = bucket('a|steel|1', ['e1']);
  const b = bucket('b|steel|1', ['e2']);

  it('keeps a dropped bucket mounted as an empty stand-in, after the live ones', () => {
    const { buckets, retired } = withRetiredBuckets([a, b], [a], new Map(), 1000, 5000);
    expect(buckets.map((item) => item.key)).toEqual(['a|steel|1', 'b|steel|1']);
    expect(buckets[0]).toBe(a);
    expect(buckets[1]).toMatchObject({ key: 'b|steel|1', ids: [], members: [], prototypes: [] });
    expect(retired.get('b|steel|1')?.since).toBe(1000);
  });

  it('forgets a stand-in once expired, and drops it as soon as its bucket is live again', () => {
    const first = withRetiredBuckets([a, b], [a], new Map(), 1000, 5000);
    const kept = withRetiredBuckets(first.buckets, [a], first.retired, 4000, 5000);
    expect(kept.retired.get('b|steel|1')?.since).toBe(1000);
    const expired = withRetiredBuckets(kept.buckets, [a], kept.retired, 7000, 5000);
    expect(expired.buckets.map((item) => item.key)).toEqual(['a|steel|1']);
    const back = withRetiredBuckets(first.buckets, [a, b], first.retired, 2000, 5000);
    expect(back.buckets).toEqual([a, b]);
    expect(back.retired.size).toBe(0);
  });
});

describe('cameraMatrixMoved', () => {
  const pose = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 25_000, -40_000, 9_000, 1];

  it('ignores the last-bit noise of an OrbitControls round trip', () => {
    const noisy = pose.map((value, index) => value + (index < 12 ? 2e-16 : 5e-10));
    expect(cameraMatrixMoved(pose, noisy)).toBe(false);
  });

  it('reports a real move or turn', () => {
    const moved = [...pose];
    moved[12] = 25_000.5;
    expect(cameraMatrixMoved(pose, moved)).toBe(true);
    const turned = [...pose];
    turned[0] = 0.9999;
    expect(cameraMatrixMoved(pose, turned)).toBe(true);
  });
});

describe('rebaseThreshold', () => {
  it('keeps the 10 m floor up close and grows with the view distance', () => {
    expect(rebaseThreshold(10)).toBe(1e4);
    expect(rebaseThreshold(50_000)).toBe(5e6);
    expect(rebaseThreshold(Number.POSITIVE_INFINITY)).toBe(1e4);
  });
});
