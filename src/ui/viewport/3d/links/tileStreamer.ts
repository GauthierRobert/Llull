// Streams one tile set (RV1 RV-M5): fetches the manifest, then the tiles `selectTiles` asks for, at most `maxConcurrent` at a time, keeps
// the built GPU values in an LRU under a byte budget and disposes what it evicts. No React, no three.js: `build` / `dispose` are injected.

import { decodeTile, tileGpuBytes, type DecodedTile } from './tileFormat';
import { TileLru, DEFAULT_TILE_BUDGET_BYTES } from './tileLru';
import type { TileManifest, TileSelection } from './tileSelect';

/** Concurrent tile downloads per tile set (named, provisional: RV1 §5d). */
const MAX_CONCURRENT_TILE_FETCHES = 6;

export interface TileSource {
  manifest(key: string, signal: AbortSignal): Promise<TileManifest>;
  tile(key: string, file: string, signal: AbortSignal): Promise<ArrayBuffer>;
}

export interface TileStreamerOptions<V> {
  readonly key: string;
  readonly source: TileSource;
  readonly build: (id: number, tile: DecodedTile) => V;
  readonly dispose: (value: V) => void;
  /** A manifest or tile arrived (or failed): re-select. */
  readonly onChange: () => void;
  readonly budgetBytes?: number;
  readonly maxConcurrent?: number;
}

export type StreamerState = 'loading' | 'ready' | 'failed';

export class TileStreamer<V> {
  state: StreamerState = 'loading';
  manifest: TileManifest | null = null;
  private readonly lru: TileLru<V>;
  private readonly inFlight = new Set<number>();
  private readonly failed = new Set<number>();
  private readonly abort = new AbortController();
  private queue: number[] = [];
  private keep: ReadonlySet<number> = new Set();
  private disposed = false;
  private readonly maxConcurrent: number;

  constructor(private readonly options: TileStreamerOptions<V>) {
    this.lru = new TileLru<V>(options.budgetBytes ?? DEFAULT_TILE_BUDGET_BYTES);
    this.maxConcurrent = options.maxConcurrent ?? MAX_CONCURRENT_TILE_FETCHES;
  }

  start(): void {
    this.options.source.manifest(this.options.key, this.abort.signal).then(
      (manifest) => {
        if (this.disposed) return;
        this.manifest = manifest;
        this.state = 'ready';
        this.options.onChange();
      },
      (error: unknown) => {
        if (this.disposed) return;
        this.state = 'failed';
        console.warn(`llull: linked tile set unavailable (${error instanceof Error ? error.message : String(error)})`);
        this.options.onChange();
      },
    );
  }

  get gpuBytes(): number {
    return this.lru.bytes;
  }

  get residentCount(): number {
    return this.lru.size;
  }

  get pending(): number {
    return this.inFlight.size + this.queue.length;
  }

  isLoaded = (id: number): boolean => this.lru.has(id);

  valueOf(id: number): V | undefined {
    return this.lru.get(id);
  }

  eachValue(visit: (value: V) => void): void {
    this.lru.values().forEach(visit);
  }

  /** Applies a selection: marks drawn tiles used, queues the requests (replacing the previous queue), evicts over budget. */
  update(selection: TileSelection, resident: ReadonlySet<number>): void {
    if (this.disposed) return;
    this.keep = resident;
    for (const id of resident) this.lru.touch(id);
    this.queue = selection.request.filter((id) => !this.inFlight.has(id) && !this.failed.has(id) && !this.lru.has(id));
    this.pump();
    this.evict();
  }

  dispose(): void {
    this.disposed = true;
    this.abort.abort();
    for (const value of this.lru.clear()) this.options.dispose(value);
  }

  private evict(): void {
    for (const { value } of this.lru.evict(this.keep)) this.options.dispose(value);
  }

  private pump(): void {
    const manifest = this.manifest;
    if (manifest === null) return;
    while (this.inFlight.size < this.maxConcurrent && this.queue.length > 0) {
      const id = this.queue.shift();
      const file = id === undefined ? undefined : manifest.tiles.find((tile) => tile.id === id)?.file;
      if (id === undefined || file === undefined) continue;
      this.inFlight.add(id);
      this.options.source.tile(this.options.key, file, this.abort.signal).then(
        (bytes) => this.arrived(id, bytes),
        (error: unknown) => this.lost(id, error),
      );
    }
  }

  private arrived(id: number, bytes: ArrayBuffer): void {
    this.inFlight.delete(id);
    if (this.disposed) return;
    try {
      const decoded = decodeTile(bytes);
      this.lru.add(id, this.options.build(id, decoded), tileGpuBytes(decoded));
    } catch (error) {
      this.failed.add(id);
      console.warn(`llull: tile ${id} is unusable (${error instanceof Error ? error.message : String(error)})`);
    }
    this.evict();
    this.pump();
    this.options.onChange();
  }

  private lost(id: number, error: unknown): void {
    this.inFlight.delete(id);
    if (this.disposed) return;
    this.failed.add(id);
    console.warn(`llull: tile ${id} unavailable (${error instanceof Error ? error.message : String(error)})`);
    this.pump();
    this.options.onChange();
  }
}
