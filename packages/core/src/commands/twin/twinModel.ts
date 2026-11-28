/** Shared pieces of the digital-twin commands (RV1 RV-M7): the slice accessors, coded refusals, the data-time param, tag statistics. */

import type { CadDocument } from '../../model/types';
import { TWIN_MAX_SAMPLES, type DataSource, type TagStats, type TwinModel } from '../../model/twin';
import type { SeriesSamples } from '../../lib/seriesCodec';
import type { TimeSeriesPort } from '../../geometry/timeSeries';
import { isReservedKey } from '../../lib/reservedKey';
import { formatDataTime, parseDataTime } from '../../lib/dataTime';
import { codedRejection } from '../noop';
import { z } from '../schema';
import type { CommandResult, ExecutionContext } from '../types';

export const EMPTY_TWIN: TwinModel = { sources: {}, bindings: {}, colourMaps: {} };

export const twinOf = (doc: CadDocument): TwinModel => doc.twin ?? EMPTY_TWIN;

export const withTwin = (doc: CadDocument, twin: TwinModel): CadDocument => ({ ...doc, twin });

const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

/** An id an agent may choose: letters, digits, `_ . -`, at most 64, not a reserved property name. */
export const isTwinId = (id: string): boolean => ID.test(id) && !isReservedKey(id);

/** One time param: ISO-8601 with an explicit offset, or epoch milliseconds (number or numeric string). */
export const dataTimeSchema = z.union([z.string(), z.number()]);

export function isResult(value: unknown): value is CommandResult {
  return typeof value === 'object' && value !== null && 'document' in value;
}

/** The refusal of `command` with a stable code; the document stays as it is. */
export function refuse(
  doc: CadDocument,
  command: string,
  code: string,
  message: string,
  remediation: string,
  ids: string[] = [],
): CommandResult {
  return codedRejection(doc, command, code, message, remediation, ids);
}

/** The installed series store, or the TWIN_STORE_UNAVAILABLE refusal. */
export function storeOf(doc: CadDocument, command: string, ctx: ExecutionContext | undefined): TimeSeriesPort | CommandResult {
  return (
    ctx?.timeSeries ??
    refuse(
      doc,
      command,
      'TWIN_STORE_UNAVAILABLE',
      'this host has no time-series store',
      'run through the llull CLI or the desktop app, which keep the series cache',
    )
  );
}

/** Epoch ms of a time param, or the TWIN_TIME_INVALID refusal naming it. */
export function timeOrRefusal(doc: CadDocument, command: string, name: string, value: string | number): number | CommandResult {
  const ms = parseDataTime(value);
  return (
    ms ??
    refuse(
      doc,
      command,
      'TWIN_TIME_INVALID',
      `${name} '${String(value)}' is neither ISO-8601 with an explicit offset nor epoch milliseconds`,
      'use e.g. 2026-11-28T10:00:00Z, 2026-11-28T11:00:00+01:00 or 1795860000000',
    )
  );
}

/** Per-tag statistics of `samples`. */
export function statsOf(samples: SeriesSamples): TagStats[] {
  return samples.tags
    .filter((entry) => entry.t.length > 0)
    .map((entry) => {
      let min = Infinity;
      let max = -Infinity;
      for (const value of entry.v) {
        if (value < min) min = value;
        if (value > max) max = value;
      }
      return { tag: entry.tag, count: entry.t.length, fromMs: entry.t[0] as number, toMs: entry.t[entry.t.length - 1] as number, min, max };
    });
}

/** Statistics of two batches of one source combined (tags ascending by name). */
export function mergeStats(a: ReadonlyArray<TagStats>, b: ReadonlyArray<TagStats>): TagStats[] {
  const merged = new Map<string, TagStats>(a.map((entry) => [entry.tag, entry]));
  for (const entry of b) {
    const old = merged.get(entry.tag);
    merged.set(
      entry.tag,
      old === undefined
        ? entry
        : {
            tag: entry.tag,
            count: old.count + entry.count,
            fromMs: Math.min(old.fromMs, entry.fromMs),
            toMs: Math.max(old.toMs, entry.toMs),
            min: Math.min(old.min, entry.min),
            max: Math.max(old.max, entry.max),
          },
    );
  }
  return [...merged.values()].sort((x, y) => (x.tag < y.tag ? -1 : x.tag > y.tag ? 1 : 0));
}

export const totalSamples = (tags: ReadonlyArray<TagStats>): number => tags.reduce((sum, entry) => sum + entry.count, 0);

/** The refusal when `extra` more samples would pass the source limit. */
export function limitRefusal(doc: CadDocument, command: string, source: DataSource | undefined, extra: number): CommandResult | null {
  const total = totalSamples(source?.tags ?? []) + extra;
  return total <= TWIN_MAX_SAMPLES
    ? null
    : refuse(
        doc,
        command,
        'TWIN_LIMIT',
        `${total} samples exceed the limit of ${TWIN_MAX_SAMPLES} per source`,
        'split the data over several sources',
      );
}

/** One line per tag: `tag: n samples, from .. to, min .. max`. */
export function tagLines(tags: ReadonlyArray<TagStats>): string {
  return tags
    .map(
      (entry) =>
        `${entry.tag}: ${entry.count} samples, ${formatDataTime(entry.fromMs)} .. ${formatDataTime(entry.toMs)}, ${entry.min} .. ${entry.max}`,
    )
    .join('; ');
}
