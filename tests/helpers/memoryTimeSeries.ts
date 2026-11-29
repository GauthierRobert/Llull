import type { TimeSeriesPort } from '@core/geometry/timeSeries';
import { decodeSeries, encodeSeries, type SeriesSamples } from '@lib/seriesCodec';
import { sha256Hex } from '@lib/sha256';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';

export interface MemoryTimeSeries extends TimeSeriesPort {
  /** Stored batches by key. */
  readonly batches: Map<string, Uint8Array>;
  /** Live buffers by broker source id (tests set them). */
  readonly buffers: Map<string, SeriesSamples>;
}

/** An in-memory content-addressed series store, as a host would provide (key = sha256 of the encoded bytes). */
export function memoryTimeSeries(): MemoryTimeSeries {
  const batches = new Map<string, Uint8Array>();
  const buffers = new Map<string, SeriesSamples>();
  return {
    batches,
    buffers,
    write: (samples) => {
      const bytes = encodeSeries(samples);
      const key = sha256Hex(bytes);
      batches.set(key, bytes);
      return key;
    },
    read: (key) => {
      const bytes = batches.get(key);
      const decoded = bytes === undefined ? null : decodeSeries(bytes);
      return decoded?.ok === true ? decoded.samples : null;
    },
    live: (sourceId) => buffers.get(sourceId) ?? null,
  };
}

/** The default execution context with `port` as its series store. */
export const withSeries = (port: TimeSeriesPort | null): ExecutionContext => ({ ...defaultContext(), timeSeries: port });
