// Time extent of the tags of data sources (pure): the default replay range and the scrubber bounds.

import type { DataSource, TwinModel } from '@core/model/twin';

/** Earliest and latest sample time over every tag of `sources`, or null when none has samples. */
export function dataRangeOf(sources: readonly DataSource[]): { readonly fromMs: number; readonly toMs: number } | null {
  let fromMs = Infinity;
  let toMs = -Infinity;
  for (const source of sources)
    for (const tag of source.tags) {
      fromMs = Math.min(fromMs, tag.fromMs);
      toMs = Math.max(toMs, tag.toMs);
    }
  return fromMs <= toMs ? { fromMs, toMs } : null;
}

/** The head after `elapsedMs` of real time at `speed` data seconds per second, clamped to `toMs`. */
export const advanceHead = (headMs: number, elapsedMs: number, speed: number, toMs: number): number =>
  Math.min(toMs, headMs + elapsedMs * speed);

/** Smallest and largest value the bound tags can take (raw * scale + offset over each tag's min / max), or null with no bound tag. */
export function bindingValueRange(twin: TwinModel): { readonly min: number; readonly max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const binding of Object.values(twin.bindings)) {
    const stats = twin.sources[binding.sourceId]?.tags.find((tag) => tag.tag === binding.tag);
    if (stats === undefined) continue;
    const [a, b] = [stats.min * (binding.scale ?? 1) + (binding.offset ?? 0), stats.max * (binding.scale ?? 1) + (binding.offset ?? 0)];
    min = Math.min(min, a, b);
    max = Math.max(max, a, b);
  }
  return min <= max ? { min, max } : null;
}
