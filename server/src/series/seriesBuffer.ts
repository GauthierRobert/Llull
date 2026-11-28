/** The ring buffer of one broker source: the last 24 hours or 1,000,000 samples, whichever is fewer (RV1 §5g RV-M7). */

import { SERIES_MAX_TAGS, type SeriesSamples } from '@lib/seriesCodec';

const BUFFER_MAX_SAMPLES = 1_000_000;
const BUFFER_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const MAX_TAG_BYTES = 256;

export interface SeriesBuffer {
  /** Add one sample; false when it is refused (non-finite, tag over 256 bytes, more than the tag limit). */
  push(tag: string, t: number, v: number): boolean;
  /** The buffered samples per tag (ascending tag, ascending time). */
  samples(): SeriesSamples;
  size(): number;
}

export function createSeriesBuffer(
  now: () => number = Date.now,
  limits: { readonly maxSamples: number; readonly maxAgeMs: number } = { maxSamples: BUFFER_MAX_SAMPLES, maxAgeMs: BUFFER_MAX_AGE_MS },
): SeriesBuffer {
  let tags: string[] = [];
  let times: number[] = [];
  let values: number[] = [];
  let head = 0;
  const known = new Set<string>();
  let cached: SeriesSamples | null = null;

  const evict = (): void => {
    const oldest = now() - limits.maxAgeMs;
    const before = head;
    while (head < times.length && (times.length - head > limits.maxSamples || (times[head] as number) < oldest)) head += 1;
    if (head !== before) cached = null;
    if (head > 4096 && head * 2 > times.length) {
      tags = tags.slice(head);
      times = times.slice(head);
      values = values.slice(head);
      head = 0;
    }
  };

  return {
    push(tag, t, v) {
      if (!Number.isFinite(t) || !Number.isFinite(v) || tag === '') return false;
      if (!known.has(tag)) {
        if (known.size >= SERIES_MAX_TAGS || Buffer.byteLength(tag) > MAX_TAG_BYTES) return false;
        known.add(tag);
      }
      tags.push(tag);
      times.push(t);
      values.push(v);
      cached = null;
      evict();
      return true;
    },
    samples() {
      evict();
      if (cached !== null) return cached;
      const byTag = new Map<string, { t: number[]; v: number[] }>();
      for (let i = head; i < times.length; i++) {
        const key = tags[i] as string;
        const entry = byTag.get(key) ?? { t: [], v: [] };
        entry.t.push(times[i] as number);
        entry.v.push(values[i] as number);
        byTag.set(key, entry);
      }
      cached = {
        tags: [...byTag]
          .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
          .map(([tag, entry]) => {
            const order = entry.t.map((_, i) => i);
            if (entry.t.some((time, i) => i > 0 && time < (entry.t[i - 1] as number)))
              order.sort((a, b) => (entry.t[a] as number) - (entry.t[b] as number) || a - b);
            return {
              tag,
              t: Float64Array.from(order, (i) => entry.t[i] as number),
              v: Float64Array.from(order, (i) => entry.v[i] as number),
            };
          }),
      };
      return cached;
    },
    size: () => times.length - head,
  };
}
