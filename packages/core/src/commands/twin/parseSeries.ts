/** Source text to series samples (RV1 RV-M7): CSV (long or wide) and JSON lines, bounded, with the line of every parse error. */

import { TWIN_MAX_SAMPLES, TWIN_MAX_TAGS, TWIN_MAX_TEXT_BYTES, type DataSourceColumns } from '../../model/twin';
import type { SeriesSamples } from '../../lib/seriesCodec';
import { readCsv } from '../../lib/csvRead';
import { parseDataTime } from '../../lib/dataTime';
import { isRecord } from '../../lib/isRecord';

export interface SeriesFormat {
  readonly format: 'csv' | 'jsonl';
  readonly columns: DataSourceColumns;
}

export type ParsedSeries =
  | { readonly ok: true; readonly samples: SeriesSamples; readonly count: number; readonly skipped: ReadonlyArray<string> }
  | { readonly ok: false; readonly code: 'TWIN_PARSE' | 'TWIN_LIMIT' | 'TWIN_TIME_INVALID'; readonly message: string };

const NUMBER = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/;
const parseError = (message: string, line?: number): ParsedSeries => ({
  ok: false,
  code: 'TWIN_PARSE',
  message: line === undefined ? message : `line ${line}: ${message}`,
});
const timeError = (message: string, line: number): ParsedSeries => ({
  ok: false,
  code: 'TWIN_TIME_INVALID',
  message: `line ${line}: ${message}`,
});
const limitError = (message: string): ParsedSeries => ({ ok: false, code: 'TWIN_LIMIT', message });

/** Accumulates samples per tag and enforces the sample / tag limits. */
class Collector {
  readonly tags = new Map<string, { t: number[]; v: number[] }>();
  count = 0;

  /** The limit message when `tag` cannot take another sample, else null. */
  add(tag: string, t: number, v: number): string | null {
    let entry = this.tags.get(tag);
    if (entry === undefined) {
      if (this.tags.size >= TWIN_MAX_TAGS) return `more than ${TWIN_MAX_TAGS} tags`;
      if (new TextEncoder().encode(tag).length > 256) return `tag name '${tag.slice(0, 40)}…' is longer than 256 bytes`;
      entry = { t: [], v: [] };
      this.tags.set(tag, entry);
    }
    if (this.count >= TWIN_MAX_SAMPLES) return `more than ${TWIN_MAX_SAMPLES} samples`;
    entry.t.push(t);
    entry.v.push(v);
    this.count += 1;
    return null;
  }

  samples(): SeriesSamples {
    const tags = [...this.tags]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([tag, entry]) => {
        const order = entry.t.map((_, i) => i);
        if (entry.t.some((time, i) => i > 0 && time < (entry.t[i - 1] as number)))
          order.sort((a, b) => (entry.t[a] as number) - (entry.t[b] as number) || a - b);
        return { tag, t: Float64Array.from(order, (i) => entry.t[i] as number), v: Float64Array.from(order, (i) => entry.v[i] as number) };
      });
    return { tags };
  }
}

function utf8Length(text: string): number {
  return text.length * 3 > TWIN_MAX_TEXT_BYTES ? new TextEncoder().encode(text).length : 0;
}

function finishParse(collector: Collector, skipped: string[]): ParsedSeries {
  return collector.count === 0
    ? parseError('the text holds no samples')
    : { ok: true, samples: collector.samples(), count: collector.count, skipped };
}

function parseCsv(text: string, columns: DataSourceColumns): ParsedSeries {
  const read = readCsv(text, { maxChars: TWIN_MAX_TEXT_BYTES, maxRows: TWIN_MAX_SAMPLES + 1, maxColumns: TWIN_MAX_TAGS + 1 });
  if (!read.ok) return parseError(`${read.code}: ${read.message}`, read.line);
  const [header = [], ...rows] = read.rows;
  const names = header.map((name) => name.trim());
  const at = (name: string | undefined): number => (name === undefined ? -1 : names.indexOf(name));
  const timeAt = at(columns.time);
  if (timeAt < 0) return parseError(`no column '${columns.time}' in the header (${names.join(', ')})`, 1);
  const collector = new Collector();
  const skipped: string[] = [];
  const long = columns.tag !== undefined && columns.value !== undefined;
  const tagAt = at(columns.tag);
  const valueAt = at(columns.value);
  if (long && (tagAt < 0 || valueAt < 0)) return parseError(`no column '${tagAt < 0 ? columns.tag : columns.value}' in the header`, 1);
  const wide = long
    ? []
    : names.flatMap((name, i) => {
        if (i === timeAt || name === '') return [];
        const first = rows.map((row) => (row[i] ?? '').trim()).find((cell) => cell !== '');
        if (first !== undefined && !NUMBER.test(first)) {
          skipped.push(name);
          return [];
        }
        return first === undefined ? [] : [{ name, i }];
      });
  if (!long && wide.length === 0) return parseError('no numeric column besides the time column (wide format)', 1);
  for (const [r, row] of rows.entries()) {
    const line = r + 2;
    if (row.every((cell) => cell.trim() === '')) continue;
    const t = parseDataTime((row[timeAt] ?? '').trim());
    if (t === null) return timeError(`time '${row[timeAt] ?? ''}' is not ISO-8601 with an explicit offset or epoch milliseconds`, line);
    const cells = long
      ? [{ name: (row[tagAt] ?? '').trim(), cell: (row[valueAt] ?? '').trim() }]
      : wide.map((c) => ({ name: c.name, cell: (row[c.i] ?? '').trim() }));
    for (const { name, cell } of cells) {
      if (!long && cell === '') continue;
      if (name === '') return parseError('empty tag name', line);
      if (!NUMBER.test(cell)) return parseError(`value '${cell}' of tag '${name}' is not a finite number`, line);
      const value = Number(cell);
      if (!Number.isFinite(value)) return parseError(`value '${cell}' of tag '${name}' is not a finite number`, line);
      const limit = collector.add(name, t, value);
      if (limit !== null) return limitError(limit);
    }
  }
  return finishParse(collector, skipped);
}

function parseJsonLines(text: string, columns: DataSourceColumns): ParsedSeries {
  const collector = new Collector();
  const long = columns.tag !== undefined && columns.value !== undefined;
  const lines = text.replace(/^﻿/, '').split(/\r?\n/);
  for (const [index, raw] of lines.entries()) {
    const line = index + 1;
    if (raw.trim() === '') continue;
    let row: unknown;
    try {
      row = JSON.parse(raw);
    } catch {
      return parseError('not valid JSON', line);
    }
    if (!isRecord(row)) return parseError('each line must be a JSON object', line);
    const t = parseDataTime(row[columns.time]);
    if (t === null) return timeError(`'${columns.time}' is missing or not ISO-8601 with an explicit offset or epoch milliseconds`, line);
    const entries: [string, unknown][] = long
      ? [[String(row[columns.tag as string] ?? ''), row[columns.value as string]]]
      : Object.entries(row).filter(([key, value]) => key !== columns.time && typeof value === 'number');
    for (const [name, value] of entries) {
      if (name === '') return parseError(`'${columns.tag}' is missing or empty`, line);
      if (typeof value !== 'number' || !Number.isFinite(value))
        return parseError(`'${long ? columns.value : name}' is not a finite number`, line);
      const limit = collector.add(name, t, value);
      if (limit !== null) return limitError(limit);
    }
  }
  return finishParse(collector, []);
}

/** Samples of `text` in `format`. Never throws. */
export function parseSeriesText(text: string, spec: SeriesFormat): ParsedSeries {
  if (text.length > TWIN_MAX_TEXT_BYTES || utf8Length(text) > TWIN_MAX_TEXT_BYTES)
    return limitError(`the text is larger than ${TWIN_MAX_TEXT_BYTES / 1024 / 1024} MiB`);
  return spec.format === 'csv' ? parseCsv(text, spec.columns) : parseJsonLines(text, spec.columns);
}
