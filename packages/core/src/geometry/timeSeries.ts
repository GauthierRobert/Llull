/**
 * Time-series port (RV1 §5g RV-M7): digital-twin samples live in the host's content-addressed series store, outside the document; the document
 * holds the batch keys (sha256 of the encoded bytes, `lib/seriesCodec`). A pure command never writes a file: `write` is an idempotent cache write
 * (same samples, same key), so a replay recomputes the same key and the document stays a pure function of its inputs (as the image asset port).
 */

import type { SeriesSamples } from '../lib/seriesCodec';

export interface TimeSeriesPort {
  /** Store the encoded samples (key = sha256 of `encodeSeries(samples)`); writing the same samples twice is a no-op. Returns the key. */
  write(samples: SeriesSamples): string;
  /** The samples stored under `key` (64 lowercase hex), or null when this machine does not hold them. */
  read(key: string): SeriesSamples | null;
  /** The host's ring buffer of broker source `sourceId`, or null when it is not connected. */
  live(sourceId: string): SeriesSamples | null;
}

let installed: TimeSeriesPort | null = null;

/** Install (or clear with null) the host's series store; `defaultContext` hands it to commands as `ctx.timeSeries`. */
export function setTimeSeriesPort(port: TimeSeriesPort | null): void {
  installed = port;
}

export function getTimeSeriesPort(): TimeSeriesPort | null {
  return installed;
}
