import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { withSeries, memoryTimeSeries } from '../../helpers/memoryTimeSeries';
import { MINUTE, T0, colouredScenario, scenario } from '../../helpers/twinScenario';

const code = (result: { error?: { code: string } }): string | undefined => result.error?.code;
type Data = {
  rows: { bindingId: string; entityId: string; value: number | null; stale: boolean; colour: string | null; sampleMs: number | null }[];
  atMs: number | null;
  mode: string;
  points: { t: number; v: number }[];
  count: number;
  downsampled: boolean;
  min: number;
  max: number;
  mean: number;
  missingBatches: string[];
};
const data = (result: { data?: unknown }): Data => result.data as Data;

describe('list_data_sources', () => {
  it('summarises an empty and a populated twin, read-only', () => {
    const empty = createEmptyDocument();
    const none = execute(empty, 'list_data_sources', {});
    expect(none.document).toBe(empty);
    expect(none.summary).toContain('No data sources');
    const { doc, ctx } = colouredScenario();
    const listed = execute(doc, 'list_data_sources', {}, ctx);
    expect(listed.document).toBe(doc);
    expect(listed.affected).toEqual([]);
    expect(listed.summary).toContain('1 data source(s), 2 binding(s), 1 colour map(s) (active map), live mode');
    expect(listed.summary).toContain('temp_a: 3 samples');
    const replay = execute(doc, 'replay_time_range', { from: T0, to: T0 + MINUTE }, ctx).document;
    expect(execute(replay, 'list_data_sources', {}, ctx).summary).toContain('replay mode');
    expect((listed.data as { sources: unknown[]; playback: unknown }).sources).toHaveLength(1);
  });
});

describe('query_data', () => {
  it('returns the statistics and every point of a small range', () => {
    const { doc, ctx } = scenario();
    const result = execute(doc, 'query_data', { sourceId: 'src', tag: 'temp_a' }, ctx);
    expect(result.document).toBe(doc);
    expect(data(result)).toMatchObject({ count: 3, min: 10, max: 30, mean: 20, downsampled: false });
    expect(data(result).points).toEqual([
      { t: T0, v: 10 },
      { t: T0 + MINUTE, v: 20 },
      { t: T0 + 2 * MINUTE, v: 30 },
    ]);
    const ranged = execute(doc, 'query_data', { sourceId: 'src', tag: 'temp_a', from: T0 + 1, to: '2026-11-28T10:01:00Z' }, ctx);
    expect(data(ranged).points).toEqual([{ t: T0 + MINUTE, v: 20 }]);
  });

  it('keeps the peaks when it reduces by min / max bucketing', () => {
    const ctx = withSeries(memoryTimeSeries());
    const rows = ['time,wave', ...Array.from({ length: 1000 }, (_, i) => `${i},${i === 500 ? 1000 : i === 250 ? -1000 : i % 7}`)];
    const bound = execute(createEmptyDocument(), 'bind_data_source', { id: 'w', text: rows.join('\n') }, ctx).document;
    const result = execute(bound, 'query_data', { sourceId: 'w', tag: 'wave', maxPoints: 20 }, ctx);
    expect(data(result).points.length).toBeLessThanOrEqual(20);
    expect(data(result).downsampled).toBe(true);
    expect(data(result).points.map((p) => p.v)).toEqual(expect.arrayContaining([1000, -1000]));
    expect(data(result).points.map((p) => p.t)).toEqual([...data(result).points.map((p) => p.t)].sort((a, b) => a - b));
    expect(data(result).count).toBe(1000);
  });

  it.each([
    ['unknown source', { sourceId: 'nope', tag: 'a' }, 'TWIN_SOURCE_UNKNOWN'],
    ['unknown tag', { sourceId: 'src', tag: 'nope' }, 'TWIN_TAG_UNKNOWN'],
    ['bad from', { sourceId: 'src', tag: 'temp_a', from: 'x' }, 'TWIN_TIME_INVALID'],
    ['bad to', { sourceId: 'src', tag: 'temp_a', to: 'x' }, 'TWIN_TIME_INVALID'],
    ['empty range', { sourceId: 'src', tag: 'temp_a', from: T0 + 5 * MINUTE }, 'TWIN_NO_DATA'],
  ])('refuses %s', (_name, params, expected) => {
    const { doc, ctx } = scenario();
    const result = execute(doc, 'query_data', params, ctx);
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(doc);
  });

  it('refuses without a store and when the batches are not on this machine', () => {
    const { doc, ctx, port } = scenario();
    expect(code(execute(doc, 'query_data', { sourceId: 'src', tag: 'temp_a' }, withSeries(null)))).toBe('TWIN_STORE_UNAVAILABLE');
    port.batches.clear();
    const gone = execute(doc, 'query_data', { sourceId: 'src', tag: 'temp_a' }, ctx);
    expect(code(gone)).toBe('TWIN_NO_DATA');
    expect(gone.summary).toContain('not on this machine');
  });

  it('reads a broker source through its live buffer merged with frozen batches', () => {
    const { doc, ctx, port } = scenario();
    const withBroker = execute(
      doc,
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1883, topics: ['a'] } },
      ctx,
    ).document;
    port.buffers.set('mq', { tags: [{ tag: 'p', t: Float64Array.of(T0, T0 + 2000), v: Float64Array.of(1, 3) }] });
    const frozen = execute(withBroker, 'snapshot_live_data', { id: 'mq' }, ctx).document;
    port.buffers.set('mq', { tags: [{ tag: 'p', t: Float64Array.of(T0, T0 + 2000, T0 + 4000), v: Float64Array.of(1, 3, 9) }] });
    const result = execute(frozen, 'query_data', { sourceId: 'mq', tag: 'p' }, ctx);
    expect(data(result).points).toEqual([
      { t: T0, v: 1 },
      { t: T0 + 2000, v: 3 },
      { t: T0 + 4000, v: 9 },
    ]);
  });
});

describe('sample_live_values', () => {
  it('reads the latest sample per binding with colours, scale and offset', () => {
    const { doc, ctx, boxes } = colouredScenario();
    const scaled = execute(doc, 'set_tag_binding', { id: 'b_temp_a', sourceId: 'src', tag: 'temp_a', scale: 2, offset: 1 }, ctx).document;
    const result = execute(scaled, 'sample_live_values', {}, ctx);
    expect(result.document).toBe(scaled);
    expect(data(result).mode).toBe('latest');
    expect(data(result).atMs).toBeNull();
    const byEntity = Object.fromEntries(data(result).rows.map((row) => [row.entityId, row]));
    expect(byEntity[boxes[0]]).toMatchObject({ value: 61, sampleMs: T0 + 2 * MINUTE, stale: false });
    expect(byEntity[boxes[1]]).toMatchObject({ value: 200, colour: '#ff0000' });
  });

  it('reads at an explicit time or at the replay head, and reports no data before the first sample', () => {
    const { doc, ctx, boxes } = colouredScenario();
    const at = execute(doc, 'sample_live_values', { at: '2026-11-28T10:01:30Z' }, ctx);
    expect(data(at).mode).toBe('at');
    expect(data(at).rows.find((row) => row.entityId === boxes[0])?.value).toBe(20);
    const replay = execute(doc, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 + MINUTE }, ctx).document;
    const head = execute(replay, 'sample_live_values', {}, ctx);
    expect(data(head).mode).toBe('replay');
    expect(data(head).atMs).toBe(T0 + MINUTE);
    const early = execute(doc, 'sample_live_values', { at: T0 - 1 }, ctx);
    expect(data(early).rows.every((row) => row.value === null && row.colour === '#404040')).toBe(true);
    expect(early.summary).toContain('2 without data');
  });

  it('flags stale values against the newest sample (live) and works without a colour map', () => {
    const { doc, ctx, boxes } = colouredScenario();
    const stale = execute(
      doc,
      'colour_by_live_value',
      { id: 's', preset: 'viridis', min: 0, max: 300, staleAfterS: 30, bindingIds: ['b_temp_a', 'b_temp_b'] },
      ctx,
    ).document;
    const rows = data(execute(stale, 'sample_live_values', {}, ctx)).rows;
    expect(rows.find((row) => row.entityId === boxes[0])?.stale).toBe(false);
    expect(rows.find((row) => row.entityId === boxes[1])?.stale).toBe(true);
    const plain = execute(scenario().doc, 'sample_live_values', {}, ctx);
    expect(data(plain).rows).toEqual([]);
    const noMap = execute(execute(doc, 'clear_live_colours', {}, ctx).document, 'sample_live_values', {}, ctx);
    expect(data(noMap).rows.every((row) => row.colour === null)).toBe(true);
    const filtered = execute(doc, 'sample_live_values', { bindingIds: ['b_temp_b'], mapId: 'map' }, ctx);
    expect(data(filtered).rows).toHaveLength(1);
  });

  it.each([
    ['bad time', { at: 'noon' }, 'TWIN_TIME_INVALID'],
    ['unknown map', { mapId: 'nope' }, 'TWIN_MAP_UNKNOWN'],
    ['unknown binding', { bindingIds: ['nope'] }, 'TWIN_BINDING_UNKNOWN'],
  ])('refuses %s', (_name, params, expected) => {
    const { doc, ctx } = colouredScenario();
    const result = execute(doc, 'sample_live_values', params, ctx);
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(doc);
  });

  it('refuses without a store', () => {
    const { doc } = colouredScenario();
    expect(code(execute(doc, 'sample_live_values', {}, withSeries(null)))).toBe('TWIN_STORE_UNAVAILABLE');
  });
});
