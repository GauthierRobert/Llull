/** Hostile-input table: the digital-twin readers of untrusted text and bytes (RV1 RV-M7): source text, data times, series batches. */
import { parseSeriesText } from '@core/commands/twin/parseSeries';
import { parseDataTime } from '@lib/dataTime';
import { decodeSeries, encodeSeries } from '@lib/seriesCodec';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument } from '@core/model/types';
import { asBytes, asText, orRefusal, repeated, type HostileReader } from './types';

const tags = (records: number): { tag: string; t: Float64Array; v: Float64Array }[] => [
  { tag: 'a', t: Float64Array.from({ length: records }, (_, i) => i), v: Float64Array.from({ length: records }, (_, i) => i * 2) },
];

const KEY = 'a'.repeat(64);

/** A saved document whose twin slice holds `batches` series keys on one source and `entityIds` ids on one binding. */
function twinDocument(batches: number, entityIds: number): string {
  const raw = JSON.parse(serializeDocument(createEmptyDocument())) as { document: Record<string, unknown> };
  raw.document['twin'] = {
    sources: {
      src: { id: 'src', name: 's', kind: 'file', format: 'csv', columns: { time: 'time' }, batches: Array(batches).fill(KEY), tags: [] },
    },
    bindings: { b: { id: 'b', sourceId: 'src', tag: 't', entityIds: Array.from({ length: entityIds }, (_, i) => `e${i}`) } },
    colourMaps: {},
  };
  return JSON.stringify(raw);
}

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
  {
    name: 'core: deserializeDocument twin slice (batches, binding entity lists)',
    covers: ['core/src/commands/persistence/twinValidation.ts:twinProblems'],
    input: 'text',
    build: (records) => twinDocument(records, records),
    read: (input) => orRefusal(() => deserializeDocument(asText(input))),
    accepts: (result) => !('refusal' in (result as object)),
    skipLinear: 'oversized lists are refused up front by design (10,000 batches, 100,000 bound ids)',
    extra: [
      { name: 'oversized batches list', input: () => twinDocument(10_001, 1) },
      { name: 'oversized binding entityIds list', input: () => twinDocument(1, 100_001) },
    ],
  },
];
