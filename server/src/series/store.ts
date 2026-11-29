/**
 * The series store of this machine (RV1 RV-M7): content-addressed batches of digital-twin samples, immutable, written atomically.
 *   `<dir>/<sha256>.llts`   the batch as `@lib/seriesCodec` encodes it; key = sha256 of those bytes
 * Environment: LLULL_SERIES_CACHE (directory, default ~/.llull/cache/series).
 */

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { decodeSeries, encodeSeries } from '@lib/seriesCodec';
import type { TimeSeriesPort } from '@core/geometry/timeSeries';
import { writeFileAtomic } from '../writeFileAtomic';

const KEY = /^[0-9a-f]{64}$/;

export function seriesCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['LLULL_SERIES_CACHE'];
  return configured !== undefined && configured !== '' ? path.resolve(configured) : path.join(homedir(), '.llull', 'cache', 'series');
}

const sha256 = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

export interface SeriesStore extends Pick<TimeSeriesPort, 'write' | 'read'> {
  readonly dir: string;
}

/** The store at `dir`. `read` checks the content hash and decodes defensively: a damaged or replaced file reads as missing. */
export function createSeriesStore(dir: string = seriesCacheDir()): SeriesStore {
  return {
    dir,
    read(key) {
      if (!KEY.test(key)) return null;
      try {
        const bytes = readFileSync(path.join(dir, `${key}.llts`));
        if (sha256(bytes) !== key) return null;
        const decoded = decodeSeries(bytes);
        return decoded.ok ? decoded.samples : null;
      } catch {
        return null;
      }
    },
    write(samples) {
      const bytes = encodeSeries(samples);
      const key = sha256(bytes);
      const target = path.join(dir, `${key}.llts`);
      if (existsSync(target)) return key;
      mkdirSync(dir, { recursive: true });
      writeFileAtomic(target, bytes);
      return key;
    },
  };
}

let shared: SeriesStore | null = null;

/** The process-wide store at the configured directory. */
export function defaultSeriesStore(): SeriesStore {
  shared ??= createSeriesStore();
  return shared;
}
