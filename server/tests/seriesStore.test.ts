import { describe, it, expect, afterEach } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { encodeSeries, type SeriesSamples } from '@lib/seriesCodec';
import { sha256Hex } from '@lib/sha256';
import { createSeriesStore, seriesCacheDir } from '../src/series/store';
import { createSeriesBuffer } from '../src/series/seriesBuffer';
import { samplePayload } from '../src/series/mqttBridge';

const dirs: string[] = [];
const temp = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'llull-series-'));
  dirs.push(dir);
  return dir;
};
afterEach(() => dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true })));

const samples: SeriesSamples = { tags: [{ tag: 'a', t: Float64Array.of(1, 2), v: Float64Array.of(10, 20) }] };

describe('series store', () => {
  it('writes <sha256>.llts atomically, idempotently, and reads it back', () => {
    const store = createSeriesStore(path.join(temp(), 'nested'));
    const key = store.write(samples);
    expect(key).toBe(sha256Hex(encodeSeries(samples)));
    expect(store.write(samples)).toBe(key);
    expect(readdirSync(store.dir)).toEqual([`${key}.llts`]);
    const read = store.read(key);
    expect(read?.tags[0]?.tag).toBe('a');
    expect([...(read?.tags[0]?.v ?? [])]).toEqual([10, 20]);
  });

  it('reads a bad key, a missing file, a damaged file and a replaced file as missing', () => {
    const store = createSeriesStore(temp());
    const key = store.write(samples);
    expect(store.read('nope')).toBeNull();
    expect(store.read('0'.repeat(64))).toBeNull();
    const file = path.join(store.dir, `${key}.llts`);
    const bytes = readFileSync(file);
    writeFileSync(file, bytes.subarray(0, bytes.length - 3));
    expect(store.read(key)).toBeNull();
    const other = store.write({ tags: [{ tag: 'b', t: Float64Array.of(1), v: Float64Array.of(1) }] });
    writeFileSync(file, readFileSync(path.join(store.dir, `${other}.llts`)));
    expect(store.read(key)).toBeNull();
  });

  it('takes its directory from LLULL_SERIES_CACHE', () => {
    expect(seriesCacheDir({ LLULL_SERIES_CACHE: '/x/y' })).toBe(path.resolve('/x/y'));
    expect(seriesCacheDir({})).toMatch(/\.llull[\\/]cache[\\/]series$/);
  });
});

describe('series ring buffer', () => {
  it('keeps the newest samples up to the count bound and the last 24 hours', () => {
    let now = 1_000_000_000;
    const buffer = createSeriesBuffer(() => now, { maxSamples: 3, maxAgeMs: 1000 });
    for (let i = 0; i < 5; i++) buffer.push('a', now + i, i);
    expect(buffer.size()).toBe(3);
    expect([...(buffer.samples().tags[0]?.v ?? [])]).toEqual([2, 3, 4]);
    now += 2000;
    expect(buffer.size()).toBe(3);
    expect(buffer.samples().tags).toEqual([]);
    expect(buffer.size()).toBe(0);
  });

  it('sorts per tag by time and refuses non-finite values, empty / long tags', () => {
    const buffer = createSeriesBuffer(() => 10);
    expect(buffer.push('b', 5, 1)).toBe(true);
    expect(buffer.push('b', 3, 2)).toBe(true);
    expect(buffer.push('a', 4, 3)).toBe(true);
    expect(buffer.push('a', Number.NaN, 1)).toBe(false);
    expect(buffer.push('a', 1, Infinity)).toBe(false);
    expect(buffer.push('', 1, 1)).toBe(false);
    expect(buffer.push('x'.repeat(300), 1, 1)).toBe(false);
    const read = buffer.samples();
    expect(read.tags.map((entry) => entry.tag)).toEqual(['a', 'b']);
    expect([...(read.tags[1]?.t ?? [])]).toEqual([3, 5]);
    expect(buffer.samples()).toBe(read);
  });

  it('compacts after many evictions', () => {
    const buffer = createSeriesBuffer(() => 0, { maxSamples: 10, maxAgeMs: 1e9 });
    for (let i = 0; i < 20000; i++) buffer.push('a', i, i);
    expect(buffer.size()).toBe(10);
    expect(buffer.samples().tags[0]?.v[9]).toBe(19999);
  });
});

describe('samplePayload', () => {
  const bytes = (text: string): Uint8Array => new TextEncoder().encode(text);
  it('reads number and json payloads, with the arrival time unless json gives t', () => {
    expect(samplePayload(bytes(' 21.5\n'), 'number', 7)).toEqual({ t: 7, v: 21.5 });
    expect(samplePayload(bytes('abc'), 'number', 7)).toBeNull();
    expect(samplePayload(bytes('{"v":3}'), 'json', 7)).toEqual({ t: 7, v: 3 });
    expect(samplePayload(bytes('{"t":"2026-11-28T10:00:00Z","v":3}'), 'json', 7)).toEqual({ t: Date.UTC(2026, 10, 28, 10), v: 3 });
    expect(samplePayload(bytes('{"t":1234,"v":3}'), 'json', 7)).toEqual({ t: 1234, v: 3 });
    for (const bad of ['{"t":"soon","v":3}', '{"v":"3"}', '[1]', 'nope', '{}']) expect(samplePayload(bytes(bad), 'json', 7)).toBeNull();
  });
});
