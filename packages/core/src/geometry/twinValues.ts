/** Values of digital-twin tags (RV1 RV-M7): the merged series of a source (stored batches + the host's live buffer) and a tag read at a time. */

import type { DataSource, TwinModel } from '../model/twin';
import type { SeriesSamples } from '../lib/seriesCodec';
import type { TimeSeriesPort } from './timeSeries';

export interface TagSeries {
  /** Epoch milliseconds, ascending. */
  readonly t: Float64Array;
  readonly v: Float64Array;
}

export interface SeriesReader {
  /** The merged series of `tag` of source `sourceId`, or null when the source or tag has no samples on this machine. */
  readonly series: (sourceId: string, tag: string) => TagSeries | null;
  /** Batch keys the store did not hold, in the order they were asked for. */
  readonly missingBatches: () => string[];
}

/** The parts as one ascending series; a sample present in two parts (a frozen live buffer) is kept once. */
function merge(parts: ReadonlyArray<TagSeries>): TagSeries {
  const [first] = parts;
  if (parts.length === 1 && first !== undefined) return first;
  const total = parts.reduce((sum, part) => sum + part.t.length, 0);
  const t = new Float64Array(total);
  const v = new Float64Array(total);
  const order = new Uint32Array(total);
  let at = 0;
  for (const part of parts) {
    t.set(part.t, at);
    v.set(part.v, at);
    at += part.t.length;
  }
  for (let i = 0; i < total; i++) order[i] = i;
  order.sort((a, b) => (t[a] as number) - (t[b] as number) || a - b);
  const keep = Array.from(order).filter((i, k) => {
    const before = order[k - 1];
    return before === undefined || t[i] !== t[before] || v[i] !== v[before];
  });
  return { t: Float64Array.from(keep, (i) => t[i] as number), v: Float64Array.from(keep, (i) => v[i] as number) };
}

function tagsOf(source: DataSource, port: TimeSeriesPort, missing: string[]): Map<string, TagSeries> {
  const parts = new Map<string, TagSeries[]>();
  const add = (samples: SeriesSamples | null): void => {
    for (const entry of samples?.tags ?? []) parts.set(entry.tag, [...(parts.get(entry.tag) ?? []), { t: entry.t, v: entry.v }]);
  };
  for (const key of source.batches) {
    const samples = port.read(key);
    if (samples === null) missing.push(key);
    add(samples);
  }
  if (source.kind === 'broker') add(port.live(source.id));
  return new Map([...parts].map(([tag, list]) => [tag, merge(list)]));
}

/** A reader over the sources of `twin`; every source is loaded once, on first use. */
export function createSeriesReader(twin: TwinModel | undefined, port: TimeSeriesPort): SeriesReader {
  const loaded = new Map<string, Map<string, TagSeries>>();
  const missing: string[] = [];
  return {
    series: (sourceId, tag) => {
      const source = twin?.sources[sourceId];
      if (source === undefined) return null;
      let tags = loaded.get(sourceId);
      if (tags === undefined) {
        tags = tagsOf(source, port, missing);
        loaded.set(sourceId, tags);
      }
      return tags.get(tag) ?? null;
    },
    missingBatches: () => [...missing],
  };
}

export interface TagReading {
  readonly value: number;
  /** Time of the sample the value rests on (the last sample at or before the asked time). */
  readonly sampleMs: number;
}

/** Index of the last sample with `t <= atMs`, or -1. */
function lastAtOrBefore(t: Float64Array, atMs: number): number {
  let low = 0;
  let high = t.length - 1;
  let found = -1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    if ((t[mid] as number) <= atMs) {
      found = mid;
      low = mid + 1;
    } else high = mid - 1;
  }
  return found;
}

/** The series read at `atMs`: the previous sample (`sample_hold`) or a linear blend with the next one; null before the first sample. */
export function readAt(series: TagSeries, atMs: number, interpolation: 'sample_hold' | 'linear'): TagReading | null {
  const i = lastAtOrBefore(series.t, atMs);
  if (i < 0) return null;
  const t0 = series.t[i] as number;
  const v0 = series.v[i] as number;
  const next = i + 1;
  if (interpolation === 'sample_hold' || next >= series.t.length) return { value: v0, sampleMs: t0 };
  const t1 = series.t[next] as number;
  const v1 = series.v[next] as number;
  return { value: t1 > t0 ? v0 + ((v1 - v0) * (atMs - t0)) / (t1 - t0) : v0, sampleMs: t0 };
}

/** The last sample of the series, or null when empty. */
export function latestOf(series: TagSeries): TagReading | null {
  const last = series.t.length - 1;
  return last < 0 ? null : { value: series.v[last] as number, sampleMs: series.t[last] as number };
}
