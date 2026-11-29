/** Read-only twin queries (RV1 RV-M7): list_data_sources, query_data, sample_live_values. */

import { createSeriesReader, type TagSeries } from '../../geometry/twinValues';
import { bindingsOf, dataTimeOf, evaluateBindings } from '../../geometry/liveColours';
import { formatDataTime } from '../../lib/dataTime';
import { defineCommand, z } from '../schema';
import { dataTimeSchema, isResult, refuse, storeOf, tagLines, timeOrRefusal, twinOf } from './twinModel';

/**
 * @affects nothing — read-only
 * @invariant document === input doc (referential equality)
 */
export const listDataSources = defineCommand({
  name: 'list_data_sources',
  description:
    'List the digital-twin slice of the document: data sources (id, kind, format, per-tag count / from / to / min / max, batches), tag bindings (id, source, tag, ' +
    'entities, scale, offset), live colour maps, the active map and the replay head. Read-only. Returns data { sources, bindings, colourMaps, activeColourMapId, playback }.',
  annotations: { readOnly: true },
  params: z.object({}),
  run: (doc) => {
    const twin = twinOf(doc);
    const sources = Object.values(twin.sources);
    return {
      document: doc,
      summary:
        sources.length === 0
          ? 'No data sources (bind_data_source adds one).'
          : `${sources.length} data source(s), ${Object.keys(twin.bindings).length} binding(s), ${Object.keys(twin.colourMaps).length} colour map(s)` +
            `${twin.activeColourMapId === undefined ? '' : ` (active ${twin.activeColourMapId})`}${twin.playback === undefined ? ', live mode' : ', replay mode'}. ` +
            sources.map((source) => `${source.id} [${source.kind}]: ${tagLines(source.tags) || 'no tags yet'}`).join(' | '),
      affected: [],
      data: {
        sources,
        bindings: Object.values(twin.bindings),
        colourMaps: Object.values(twin.colourMaps),
        activeColourMapId: twin.activeColourMapId ?? null,
        playback: twin.playback ?? null,
      },
    };
  },
});

interface Point {
  readonly t: number;
  readonly v: number;
}

/** At most `maxPoints` points of `series[lo..hi)`: all of them when they fit, else the minimum and maximum of each of maxPoints / 2 buckets, in time order. */
function bucketed(series: TagSeries, lo: number, hi: number, maxPoints: number): Point[] {
  const n = hi - lo;
  const at = (i: number): Point => ({ t: series.t[i] as number, v: series.v[i] as number });
  if (n <= maxPoints) return Array.from({ length: n }, (_, k) => at(lo + k));
  const buckets = Math.max(1, Math.floor(maxPoints / 2));
  const points: Point[] = [];
  for (let b = 0; b < buckets; b++) {
    const start = lo + Math.floor((b * n) / buckets);
    const end = lo + Math.floor(((b + 1) * n) / buckets);
    let low = start;
    let high = start;
    for (let i = start; i < end; i++) {
      if ((series.v[i] as number) < (series.v[low] as number)) low = i;
      if ((series.v[i] as number) > (series.v[high] as number)) high = i;
    }
    for (const i of low === high ? [low] : low < high ? [low, high] : [high, low]) points.push(at(i));
  }
  return points;
}

/** First index whose time is at or after `ms` (`inclusive` false: strictly after). */
const searchTime = (t: Float64Array, ms: number, inclusive: boolean): number => {
  let lo = 0;
  let hi = t.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    const time = t[mid] as number;
    if (inclusive ? time < ms : time <= ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/**
 * @affects nothing — read-only
 * @failure TWIN_SOURCE_UNKNOWN | TWIN_TAG_UNKNOWN | TWIN_STORE_UNAVAILABLE | TWIN_TIME_INVALID | TWIN_NO_DATA -> unchanged doc, rejected
 */
export const queryData = defineCommand({
  name: 'query_data',
  description:
    'Read the samples of one tag of a data source, optionally between `from` and `to` (ISO-8601 with offset or epoch ms, inclusive). The reply holds the statistics of ' +
    'the range (count, first / last time, min, max, mean) and at most `maxPoints` points { t (epoch ms), v }: more samples are reduced by min / max bucketing, which ' +
    'keeps the peaks. Read-only. Errors: TWIN_SOURCE_UNKNOWN, TWIN_TAG_UNKNOWN, TWIN_STORE_UNAVAILABLE, TWIN_TIME_INVALID, TWIN_NO_DATA (nothing in the range, or the ' +
    'batches are not on this machine). Returns data { sourceId, tag, count, fromMs, toMs, min, max, mean, downsampled, points, missingBatches }.',
  annotations: { readOnly: true },
  params: z.object({
    sourceId: z.string().describe('Id of the data source (list_data_sources).'),
    tag: z.string().describe('Tag name inside the source.'),
    from: dataTimeSchema
      .optional()
      .describe('Start of the range, inclusive (ISO-8601 with offset or epoch ms). Default: the first sample.'),
    to: dataTimeSchema.optional().describe('End of the range, inclusive. Default: the last sample.'),
    maxPoints: z.number().int().min(2).max(100000).optional().describe('Most points returned, 2..100000 (default 500).'),
  }),
  run: (doc, params, ctx) => {
    const command = 'query_data';
    const twin = twinOf(doc);
    const { sourceId, tag } = params;
    const source = Object.hasOwn(twin.sources, sourceId) ? twin.sources[sourceId] : undefined;
    if (source === undefined)
      return refuse(doc, command, 'TWIN_SOURCE_UNKNOWN', `no data source '${sourceId}'`, 'list_data_sources shows the ids', [sourceId]);
    if (source.kind === 'file' && !source.tags.some((entry) => entry.tag === tag))
      return refuse(doc, command, 'TWIN_TAG_UNKNOWN', `source '${sourceId}' has no tag '${tag}'`, 'list_data_sources shows the tags', [
        sourceId,
      ]);
    const port = storeOf(doc, command, ctx);
    if (isResult(port)) return port;
    const fromMs = params.from === undefined ? -Infinity : timeOrRefusal(doc, command, 'from', params.from);
    if (isResult(fromMs)) return fromMs;
    const toMs = params.to === undefined ? Infinity : timeOrRefusal(doc, command, 'to', params.to);
    if (isResult(toMs)) return toMs;
    const reader = createSeriesReader(twin, port);
    const series = reader.series(sourceId, tag);
    const lo = series === null ? 0 : searchTime(series.t, fromMs, true);
    const hi = series === null ? 0 : searchTime(series.t, toMs, false);
    const missing = reader.missingBatches();
    if (series === null || hi <= lo)
      return refuse(
        doc,
        command,
        'TWIN_NO_DATA',
        `no samples of '${tag}' in the range${missing.length === 0 ? '' : ` (${missing.length} batch(es) not on this machine)`}`,
        'check the range with list_data_sources, or refresh_data_source on this machine',
        [sourceId],
      );
    let min = Infinity;
    let max = -Infinity;
    let sum = 0;
    for (let i = lo; i < hi; i++) {
      const value = series.v[i] as number;
      min = Math.min(min, value);
      max = Math.max(max, value);
      sum += value;
    }
    const count = hi - lo;
    const points = bucketed(series, lo, hi, params.maxPoints ?? 500);
    const first = series.t[lo] as number;
    const last = series.t[hi - 1] as number;
    return {
      document: doc,
      summary: `${tag} of ${sourceId}: ${count} samples ${formatDataTime(first)} .. ${formatDataTime(last)}, min ${min}, max ${max}, mean ${sum / count}; ${points.length} point(s) returned${points.length < count ? ' (min / max bucketing)' : ''}.`,
      affected: [],
      data: {
        sourceId,
        tag,
        count,
        fromMs: first,
        toMs: last,
        min,
        max,
        mean: sum / count,
        downsampled: points.length < count,
        points,
        missingBatches: missing,
      },
    };
  },
});

/**
 * @affects nothing — read-only
 * @invariant time of the reading: `at`, else the replay head, else the latest sample; the host clock is never read
 * @failure TWIN_STORE_UNAVAILABLE | TWIN_TIME_INVALID | TWIN_MAP_UNKNOWN | TWIN_BINDING_UNKNOWN -> unchanged doc, rejected
 */
export const sampleLiveValues = defineCommand({
  name: 'sample_live_values',
  description:
    'Read the value every tag binding gives its entities: per bound entity { bindingId, entityId, tag, value (raw * scale + offset), sampleMs (time of the sample ' +
    'the value rests on), stale, colour }. Time of the reading: `at` (ISO-8601 with offset or epoch ms), else the replay head (replay_time_range), else the latest ' +
    "sample of each tag. The colour is the one render_view paints (the active colour map, or `mapId`; null without a map); stale is relative to the map's staleAfterS. " +
    'Read-only; the viewport polls it. Errors: TWIN_STORE_UNAVAILABLE, TWIN_TIME_INVALID, TWIN_MAP_UNKNOWN, TWIN_BINDING_UNKNOWN. ' +
    'Returns data { atMs (null = latest), mode ("at" | "replay" | "latest"), rows, missingBatches }.',
  annotations: { readOnly: true },
  params: z.object({
    at: dataTimeSchema
      .optional()
      .describe('Time to read at: ISO-8601 with offset or epoch ms. Default: the replay head, else the latest sample.'),
    mapId: z.string().optional().describe('Colour map to colour with. Default: the active live colour map.'),
    bindingIds: z.array(z.string()).optional().describe('Only these bindings. Default: the bindings of the map, else all.'),
  }),
  run: (doc, params, ctx) => {
    const command = 'sample_live_values';
    const twin = twinOf(doc);
    const port = storeOf(doc, command, ctx);
    if (isResult(port)) return port;
    const explicit = params.at === undefined ? null : timeOrRefusal(doc, command, 'at', params.at);
    if (isResult(explicit)) return explicit;
    const mapId = params.mapId ?? twin.activeColourMapId;
    const map = mapId === undefined ? null : Object.hasOwn(twin.colourMaps, mapId) ? (twin.colourMaps[mapId] ?? null) : null;
    if (params.mapId !== undefined && map === null)
      return refuse(doc, command, 'TWIN_MAP_UNKNOWN', `no colour map '${params.mapId}'`, 'colour_by_live_value creates one', [
        params.mapId,
      ]);
    const unknown = (params.bindingIds ?? []).filter((id) => !Object.hasOwn(twin.bindings, id));
    if (unknown.length > 0)
      return refuse(
        doc,
        command,
        'TWIN_BINDING_UNKNOWN',
        `no tag binding ${unknown.join(', ')}`,
        'list_data_sources shows the bindings',
        unknown,
      );
    const atMs = dataTimeOf(twin, explicit);
    const bindings = bindingsOf(twin, map).filter((binding) => params.bindingIds === undefined || params.bindingIds.includes(binding.id));
    const reader = createSeriesReader(twin, port);
    const values = evaluateBindings(bindings, reader, map, atMs);
    const rows = values.flatMap((bound) =>
      bound.entityIds.map((entityId) => ({
        bindingId: bound.bindingId,
        entityId,
        tag: bound.tag,
        value: bound.value,
        sampleMs: bound.sampleMs,
        stale: bound.stale,
        colour: bound.colour,
      })),
    );
    const mode = explicit !== null ? 'at' : atMs !== null ? 'replay' : 'latest';
    const noData = values.filter((bound) => bound.value === null).length;
    return {
      document: doc,
      summary: `${rows.length} bound entit${rows.length === 1 ? 'y' : 'ies'} over ${values.length} binding(s), ${mode === 'latest' ? 'latest samples' : `at ${formatDataTime(atMs as number)}`}; ${noData} without data, ${values.filter((b) => b.stale).length} stale.`,
      affected: [],
      data: { atMs, mode, rows, missingBatches: reader.missingBatches() },
    };
  },
});
