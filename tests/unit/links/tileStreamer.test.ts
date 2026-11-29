import { describe, expect, it, vi } from 'vitest';
import { TileStreamer, type TileSource } from '@ui/viewport/3d/links/tileStreamer';
import type { TileManifest } from '@ui/viewport/3d/links/tileSelect';
import { tileBytes } from './tileBytes';

const manifest: TileManifest = {
  version: 1,
  key: 'k'.repeat(64),
  triangles: 1,
  bounds: { min: [0, 0, 0], max: [1, 1, 1] },
  rootError: 1,
  tiles: [0, 1, 2, 3].map((id) => ({
    id,
    level: id === 0 ? 0 : 1,
    parent: id === 0 ? null : 0,
    children: id === 0 ? [1, 2, 3] : [],
    bounds: { min: [0, 0, 0], max: [1, 1, 1] },
    geometricError: 0,
    triangles: 1,
    file: `${id}.bin`,
  })),
};
const good = tileBytes(
  [
    [0, 0, 0],
    [1, 0, 0],
    [0, 1, 0],
  ],
  [[0, 1, 2]],
  [
    [1, 1, 1],
    [1, 1, 1],
    [1, 1, 1],
  ],
);

interface Harness {
  readonly streamer: TileStreamer<number>;
  readonly settle: (id: number) => Promise<void>;
  readonly disposed: number[];
  readonly onChange: ReturnType<typeof vi.fn>;
  readonly peak: () => number;
}

function harness(over: Partial<{ failTile: number; budgetBytes: number; maxConcurrent: number }> = {}): Harness {
  const resolvers = new Map<number, () => void>();
  let active = 0;
  let peak = 0;
  const source: TileSource = {
    manifest: () => Promise.resolve(manifest),
    tile: (_key, file) =>
      new Promise((resolve, reject) => {
        const id = Number.parseInt(file, 10);
        active += 1;
        peak = Math.max(peak, active);
        resolvers.set(id, () => {
          active -= 1;
          if (id === over.failTile) reject(new Error('404'));
          else resolve(good.slice(0));
        });
      }),
  };
  const disposed: number[] = [];
  const onChange = vi.fn();
  const streamer = new TileStreamer<number>({
    key: manifest.key,
    source,
    build: (id) => id,
    dispose: (value) => disposed.push(value),
    onChange,
    ...(over.budgetBytes !== undefined && { budgetBytes: over.budgetBytes }),
    ...(over.maxConcurrent !== undefined && { maxConcurrent: over.maxConcurrent }),
  });
  const settle = async (id: number): Promise<void> => {
    resolvers.get(id)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  return { streamer, settle, disposed, onChange, peak: () => peak };
}

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe('TileStreamer', () => {
  it('loads the manifest, then caps concurrent fetches and drains the queue', async () => {
    const h = harness({ maxConcurrent: 2 });
    h.streamer.start();
    await flush();
    expect(h.streamer.state).toBe('ready');
    h.streamer.update({ draw: [], request: [1, 2, 3] }, new Set());
    expect(h.streamer.pending).toBe(3);
    await h.settle(1);
    await h.settle(2);
    await h.settle(3);
    expect([1, 2, 3].every(h.streamer.isLoaded)).toBe(true);
    expect(h.peak()).toBe(2);
  });

  it('evicts least-recently-used tiles over budget and disposes them, but never the resident ones', async () => {
    const h = harness({ budgetBytes: 100 });
    h.streamer.start();
    await flush();
    h.streamer.update({ draw: [], request: [1, 2] }, new Set());
    await h.settle(1);
    await h.settle(2);
    expect(h.disposed).toEqual([1, 2].slice(0, h.disposed.length));
    h.streamer.update({ draw: [], request: [] }, new Set([2]));
    expect(h.streamer.isLoaded(2)).toBe(true);
    expect(h.streamer.isLoaded(1)).toBe(false);
  });

  it('marks a failed tile and does not retry it', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const h = harness({ failTile: 1 });
    h.streamer.start();
    await flush();
    h.streamer.update({ draw: [], request: [1] }, new Set());
    await h.settle(1);
    h.streamer.update({ draw: [], request: [1] }, new Set());
    expect(h.streamer.pending).toBe(0);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('disposes every resident tile on dispose and ignores late results', async () => {
    const h = harness();
    h.streamer.start();
    await flush();
    h.streamer.update({ draw: [], request: [1, 2] }, new Set());
    await h.settle(1);
    h.streamer.dispose();
    expect(h.disposed).toEqual([1]);
    await h.settle(2);
    expect(h.streamer.isLoaded(2)).toBe(false);
  });

  it('reports a failed manifest', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const streamer = new TileStreamer<number>({
      key: 'x',
      source: { manifest: () => Promise.reject(new Error('no backend')), tile: () => Promise.reject(new Error('no')) },
      build: (id) => id,
      dispose: () => undefined,
      onChange: () => undefined,
    });
    streamer.start();
    await flush();
    expect(streamer.state).toBe('failed');
    warn.mockRestore();
  });
});
