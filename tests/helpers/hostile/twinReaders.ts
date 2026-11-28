/** Hostile-input table: the digital-twin readers of untrusted text and bytes (RV1 RV-M7): source text, data times, series batches. */
import { parseSeriesText } from '@core/commands/twin/parseSeries';
import { parseDataTime } from '@lib/dataTime';
import { decodeSeries, encodeSeries } from '@lib/seriesCodec';
import { asBytes, asText, repeated, type HostileReader } from './types';

const tags = (records: number): { tag: string; t: Float64Array; v: Float64Array }[] => [
  { tag: 'a', t: Float64Array.from({ length: records }, (_, i) => i), v: Float64Array.from({ length: records }, (_, i) => i * 2) },
];

export const TWIN_READERS: readonly HostileReader[] = [
  {
    name: 'core: parseSeriesText csv (digital-twin source text)',
    covers: ['core/src/commands/twin/parseSeries.ts:parseSeriesText'],
    input: 'text',
    build: (records) => repeated('time,a,b\n', (i) => `${i},${i},${i + 1}\n`, '', Math.max(1, records)),
    read: (input) => parseSeriesText(asText(input), { format: 'csv', columns: { time: 'time' } }),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: parseSeriesText jsonl (digital-twin source text)',
    covers: [],
    input: 'text',
    build: (records) => repeated('', (i) => `{"time":${i},"a":${i}}\n`, '', Math.max(1, records)),
    read: (input) => parseSeriesText(asText(input), { format: 'jsonl', columns: { time: 'time' } }),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
  {
    name: 'core: parseDataTime (ISO-8601 with offset, epoch ms)',
    covers: ['core/src/lib/dataTime.ts:parseDataTime'],
    input: 'text',
    build: (records) => `2026-11-28T10:00:00.${'5'.repeat(Math.min(records, 9))}Z`,
    read: (input) => parseDataTime(asText(input)),
    accepts: (result) => typeof result === 'number',
    skipLinear: 'one anchored regex over one short value',
  },
  {
    name: 'core: decodeSeries (series batch bytes)',
    covers: [],
    input: 'bytes',
    build: (records) => encodeSeries({ tags: tags(records) }),
    read: (input) => decodeSeries(asBytes(input)),
    accepts: (result) => (result as { ok: boolean }).ok,
  },
];
