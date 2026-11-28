import { describe, it, expect } from 'vitest';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { setTimeSeriesPort } from '@core/geometry/timeSeries';
import { setMeshAssetPort } from '@core/geometry/mesh/assets';
import type { ExecutionContext } from '@core/commands/types';
import { memoryTimeSeries, withSeries } from '../../helpers/memoryTimeSeries';
import { MINUTE, T0, WIDE_CSV, scenario } from '../../helpers/twinScenario';
import type { SeriesSamples } from '@lib/seriesCodec';
import { memoryMeshAssets } from '../../helpers/memoryMeshAssets';

const LONG_CSV = ['ts,sensor,reading', '2026-11-28T10:01:00Z,p1,2', '2026-11-28T10:00:00Z,p1,1', '1795860000000,p2,9'].join('\n');
const code = (result: { error?: { code: string } }): string | undefined => result.error?.code;

describe('bind_data_source', () => {
  it('binds a wide CSV: per tag statistics, a stored batch, a deterministic id', () => {
    const { doc, port } = scenario();
    const src = doc.twin?.sources['src'];
    expect(src?.kind).toBe('file');
    expect(src?.tags).toEqual([
      { tag: 'temp_a', count: 3, fromMs: T0, toMs: T0 + 2 * MINUTE, min: 10, max: 30 },
      { tag: 'temp_b', count: 2, fromMs: T0, toMs: T0 + MINUTE, min: 100, max: 200 },
    ]);
    expect(src?.batches).toHaveLength(1);
    expect(port.batches.has(src?.batches[0] as string)).toBe(true);
  });

  it('reports every tag in the summary, skipped columns and affected ids', () => {
    const port = memoryTimeSeries();
    const result = execute(createEmptyDocument(), 'bind_data_source', { text: WIDE_CSV }, withSeries(port));
    expect(result.affected).toHaveLength(1);
    expect(result.affected[0]).toMatch(/^src-/);
    expect(result.summary).toContain('2 tag(s), 5 samples');
    expect(result.summary).toContain('temp_a: 3 samples');
    expect(result.summary).toContain('temp_b: 2 samples');
    expect(result.summary).toContain('Skipped non-numeric column(s): note');
  });

  it('binds a long CSV (unordered rows, epoch ms times) and JSON lines', () => {
    const ctx = withSeries(memoryTimeSeries());
    const long = execute(
      createEmptyDocument(),
      'bind_data_source',
      { id: 'l', text: LONG_CSV, columns: { time: 'ts', tag: 'sensor', value: 'reading' } },
      ctx,
    );
    const tags = long.document.twin?.sources['l']?.tags;
    expect(tags?.map((entry) => [entry.tag, entry.count, entry.fromMs])).toEqual([
      ['p1', 2, T0],
      ['p2', 1, 1795860000000],
    ]);
    const jsonl = ['{"t":"2026-11-28T10:00:00Z","a":1,"b":2,"s":"x"}', '', '{"t":1,"a":3}'].join('\n');
    const wide = execute(createEmptyDocument(), 'bind_data_source', { id: 'j', format: 'jsonl', text: jsonl, columns: { time: 't' } }, ctx);
    expect(wide.document.twin?.sources['j']?.tags.map((entry) => [entry.tag, entry.count])).toEqual([
      ['a', 2],
      ['b', 1],
    ]);
    const longJson = '{"time":5,"tag":"x","value":2.5}\n{"time":6,"tag":"x","value":3}';
    const j2 = execute(
      createEmptyDocument(),
      'bind_data_source',
      { id: 'k', format: 'jsonl', text: longJson, columns: { tag: 'tag', value: 'value' } },
      ctx,
    );
    expect(j2.document.twin?.sources['k']?.tags[0]).toMatchObject({ tag: 'x', count: 2, min: 2.5, max: 3 });
  });

  it('is pure and records no host state in the document', () => {
    const ctx = withSeries(memoryTimeSeries());
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    const a = execute(doc, 'bind_data_source', { id: 'x', text: WIDE_CSV }, ctx);
    expect(JSON.stringify(doc)).toBe(before);
    const b = execute(doc, 'bind_data_source', { id: 'x', text: WIDE_CSV }, withSeries(memoryTimeSeries()));
    expect(b.document).toEqual(a.document);
  });

  it('stores a broker source with no batches and refuses a non-local host', () => {
    const ctx = withSeries(null);
    const ok = execute(
      createEmptyDocument(),
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: '[::1]', port: 1883, topics: ['plant/#'] } },
      ctx,
    );
    expect(ok.document.twin?.sources['mq']).toMatchObject({
      kind: 'broker',
      batches: [],
      tags: [],
      broker: { host: '::1', port: 1883, payload: 'json' },
    });
    const cloud = execute(
      createEmptyDocument(),
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'broker.example.com', port: 1883, topics: ['a'] } },
      ctx,
    );
    expect(code(cloud)).toBe('TWIN_BROKER_NOT_LOCAL');
    expect(cloud.document.twin).toBeUndefined();
    const missing = execute(createEmptyDocument(), 'bind_data_source', { kind: 'broker' }, ctx);
    expect(code(missing)).toBe('TWIN_PARAMS_INVALID');
  });

  it.each([
    ['no store', { text: WIDE_CSV }, 'TWIN_STORE_UNAVAILABLE', false],
    ['no text', {}, 'TWIN_PARAMS_INVALID', true],
    ['bad id', { id: 'bad id!', text: WIDE_CSV }, 'TWIN_ID_INVALID', true],
    ['half long columns', { text: LONG_CSV, columns: { tag: 'sensor' } }, 'TWIN_PARAMS_INVALID', true],
    ['missing time column', { text: WIDE_CSV, columns: { time: 'when' } }, 'TWIN_PARSE', true],
    ['missing long column', { text: LONG_CSV, columns: { time: 'ts', tag: 'sensor', value: 'nope' } }, 'TWIN_PARSE', true],
    ['no numeric column', { text: 'time,a\n1,x' }, 'TWIN_PARSE', true],
    ['bad number', { text: 'time,a\n1,2\n2,oops\n' }, 'TWIN_PARSE', true],
    ['local time', { text: 'time,a\n2026-11-28T10:00:00,1' }, 'TWIN_TIME_INVALID', true],
    ['empty text', { text: '' }, 'TWIN_PARSE', true],
    ['bad json', { format: 'jsonl', text: '{"time":1,"a":1}\nnot json' }, 'TWIN_PARSE', true],
    ['json array line', { format: 'jsonl', text: '[1]' }, 'TWIN_PARSE', true],
    ['json bad time', { format: 'jsonl', text: '{"time":"soon","a":1}' }, 'TWIN_TIME_INVALID', true],
    [
      'json long bad value',
      { format: 'jsonl', text: '{"time":1,"tag":"a","value":"x"}', columns: { tag: 'tag', value: 'value' } },
      'TWIN_PARSE',
      true,
    ],
    ['json long no tag', { format: 'jsonl', text: '{"time":1,"value":1}', columns: { tag: 'tag', value: 'value' } }, 'TWIN_PARSE', true],
  ])('refuses %s with %s and leaves the document unchanged', (_name, params, expected, store) => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'bind_data_source', params, withSeries(store ? memoryTimeSeries() : null));
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
  });

  it('names the line of a parse error', () => {
    const result = execute(createEmptyDocument(), 'bind_data_source', { text: 'time,a\n1,2\n2,oops\n' }, withSeries(memoryTimeSeries()));
    expect(result.summary).toContain('line 3');
  });

  it('refuses an existing id and more than the byte limit', () => {
    const { doc, ctx } = scenario();
    expect(code(execute(doc, 'bind_data_source', { id: 'src', text: WIDE_CSV }, ctx))).toBe('TWIN_ID_EXISTS');
    const big = 'time,a\n' + '1,1\n'.repeat(4);
    const huge = execute(createEmptyDocument(), 'bind_data_source', { text: big + ' '.repeat(33 * 1024 * 1024) }, ctx);
    expect(code(huge)).toBe('TWIN_LIMIT');
  });

  it('uses the installed port by default: TWIN_STORE_UNAVAILABLE without one, a stored batch with one', () => {
    expect(defaultContext().timeSeries).toBeNull();
    expect(code(execute(createEmptyDocument(), 'bind_data_source', { text: WIDE_CSV }))).toBe('TWIN_STORE_UNAVAILABLE');
    const port = memoryTimeSeries();
    setTimeSeriesPort(port);
    try {
      expect(execute(createEmptyDocument(), 'bind_data_source', { text: WIDE_CSV }).affected).toHaveLength(1);
      expect(port.batches.size).toBe(1);
    } finally {
      setTimeSeriesPort(null);
    }
  });
});

describe('fileKey (raw file bytes in the mesh asset store)', () => {
  const bytes = new TextEncoder().encode(WIDE_CSV);
  const withFile = (): { ctx: ExecutionContext; key: string } => {
    const assets = memoryMeshAssets();
    return { ctx: { ...withSeries(memoryTimeSeries()), meshAssets: assets }, key: assets.putFile(bytes) };
  };

  it('binds and refreshes from the stored file; the step holds the batch key, neither the text nor the file key', () => {
    const { ctx, key } = withFile();
    const frozen = JSON.stringify({ id: 'f', fileKey: key });
    const params = JSON.parse(frozen) as { id: string; fileKey: string };
    const before = createEmptyDocument();
    const snapshot = JSON.stringify(before);
    const bound = execute(before, 'bind_data_source', params, ctx);
    expect(JSON.stringify(before)).toBe(snapshot);
    expect(bound.document.twin?.sources['f']?.tags.map((entry) => entry.tag)).toEqual(['temp_a', 'temp_b']);
    expect(JSON.stringify(bound.document.featureHistory)).not.toContain(key);
    expect(JSON.stringify(bound.document.featureHistory)).toContain(bound.document.twin?.sources['f']?.batches[0] as string);
    expect(JSON.stringify(bound.document.featureHistory)).not.toContain('temp_a,temp_b');
    const again = execute(createEmptyDocument(), 'bind_data_source', params, ctx);
    expect(again.document.twin?.sources['f']?.batches).toEqual(bound.document.twin?.sources['f']?.batches);
    const refreshed = execute(bound.document, 'refresh_data_source', { id: 'f', fileKey: key, append: true }, ctx);
    expect(refreshed.document.twin?.sources['f']?.batches).toHaveLength(2);
  });

  it.each([
    ['unknown key', { fileKey: 'a'.repeat(64) }, 'TWIN_ASSET_UNAVAILABLE'],
    ['malformed key', { fileKey: 'xyz' }, 'TWIN_PARAMS_INVALID'],
    ['text and key', { fileKey: 'a'.repeat(64), text: WIDE_CSV }, 'TWIN_PARAMS_INVALID'],
    ['inline text over 1 MiB', { text: 'time,a\n' + '1,1\n'.repeat(300_000) }, 'TWIN_LIMIT'],
  ])('refuses %s', (_name, params, expected) => {
    const { ctx } = withFile();
    for (const command of ['bind_data_source', 'refresh_data_source']) {
      const doc = command === 'bind_data_source' ? createEmptyDocument() : scenario().doc;
      const run = execute(doc, command, { id: 'src', ...params }, { ...ctx, timeSeries: scenario().port });
      expect(code(run)).toBe(expected);
      expect(run.document).toBe(doc);
    }
  });

  it('refuses without an asset store, a file over 32 MiB, and uses the installed mesh port by default', () => {
    const { key } = withFile();
    const noAssets = { ...withSeries(memoryTimeSeries()), meshAssets: null };
    expect(code(execute(createEmptyDocument(), 'bind_data_source', { fileKey: key }, noAssets))).toBe('TWIN_ASSET_UNAVAILABLE');
    const assets = memoryMeshAssets();
    const huge = assets.putFile(new Uint8Array(33 * 1024 * 1024));
    expect(
      code(
        execute(createEmptyDocument(), 'bind_data_source', { fileKey: huge }, { ...withSeries(memoryTimeSeries()), meshAssets: assets }),
      ),
    ).toBe('TWIN_LIMIT');
    setMeshAssetPort(assets);
    try {
      const run = execute(createEmptyDocument(), 'bind_data_source', { fileKey: assets.putFile(bytes) }, withSeries(memoryTimeSeries()));
      expect(run.affected).toHaveLength(1);
    } finally {
      setMeshAssetPort(null);
    }
  });
});

describe('refresh_data_source', () => {
  it('replaces the data, or appends a batch', () => {
    const { doc, ctx } = scenario();
    const replaced = execute(doc, 'refresh_data_source', { id: 'src', text: 'time,temp_a\n2026-11-29T00:00:00Z,5' }, ctx);
    expect(replaced.affected).toEqual(['src']);
    expect(replaced.document.twin?.sources['src']?.tags).toHaveLength(1);
    const appended = execute(
      doc,
      'refresh_data_source',
      { id: 'src', text: 'time,temp_a\n2026-11-29T00:00:00Z,50', append: true, path: 'b.csv' },
      ctx,
    );
    const src = appended.document.twin?.sources['src'];
    expect(src?.batches).toHaveLength(2);
    expect(src?.path).toBe('b.csv');
    expect(src?.tags.find((entry) => entry.tag === 'temp_a')).toMatchObject({ count: 4, max: 50, min: 10 });
    expect(src?.tags.map((entry) => entry.tag)).toEqual(['temp_a', 'temp_b']);
  });

  it('refuses unknown ids, broker sources, missing store and bad text', () => {
    const { doc, ctx } = scenario();
    expect(code(execute(doc, 'refresh_data_source', { id: 'nope', text: WIDE_CSV }, ctx))).toBe('TWIN_SOURCE_UNKNOWN');
    const withBroker = execute(
      doc,
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1, topics: ['a'] } },
      ctx,
    ).document;
    expect(code(execute(withBroker, 'refresh_data_source', { id: 'mq', text: WIDE_CSV }, ctx))).toBe('TWIN_SOURCE_KIND');
    expect(code(execute(doc, 'refresh_data_source', { id: 'src', text: WIDE_CSV }, withSeries(null)))).toBe('TWIN_STORE_UNAVAILABLE');
    expect(code(execute(doc, 'refresh_data_source', { id: 'src', text: 'time,a\n1,x' }, ctx))).toBe('TWIN_PARSE');
  });
});

describe('remove_data_source and snapshot_live_data', () => {
  it('refuses a bound source (TWIN_IN_USE) unless forced, then removes its bindings', () => {
    const { doc, ctx } = scenario();
    const bound = execute(doc, 'set_tag_binding', { id: 'b1', sourceId: 'src', tag: 'temp_a' }, ctx).document;
    const withMap = execute(
      bound,
      'colour_by_live_value',
      { id: 'm', preset: 'viridis', min: 0, max: 1, bindingIds: ['b1'] },
      ctx,
    ).document;
    const refused = execute(withMap, 'remove_data_source', { id: 'src' }, ctx);
    expect(code(refused)).toBe('TWIN_IN_USE');
    expect(refused.document).toBe(withMap);
    const forced = execute(withMap, 'remove_data_source', { id: 'src', force: true }, ctx);
    expect(forced.affected).toEqual(['src', 'b1']);
    expect(forced.document.twin?.sources).toEqual({});
    expect(forced.document.twin?.bindings).toEqual({});
    expect(forced.document.twin?.colourMaps['m']?.bindingIds).toEqual([]);
    const free = execute(doc, 'remove_data_source', { id: 'src' }, ctx);
    expect(free.document.twin?.sources).toEqual({});
    expect(code(execute(doc, 'remove_data_source', { id: 'nope' }, ctx))).toBe('TWIN_SOURCE_UNKNOWN');
  });

  it('freezes a broker live buffer into a batch (once), refusing file sources and empty buffers', () => {
    const { doc, ctx, port } = scenario();
    const withBroker = execute(
      doc,
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1883, topics: ['a'] } },
      ctx,
    ).document;
    expect(code(execute(withBroker, 'snapshot_live_data', { id: 'mq' }, ctx))).toBe('TWIN_NO_LIVE_DATA');
    port.buffers.set('mq', { tags: [{ tag: 'p', t: Float64Array.of(T0, T0 + 1000), v: Float64Array.of(1, 4) }] });
    const frozen = execute(withBroker, 'snapshot_live_data', { id: 'mq' }, ctx);
    const src = frozen.document.twin?.sources['mq'];
    expect(src?.batches).toHaveLength(1);
    expect(src?.tags).toEqual([{ tag: 'p', count: 2, fromMs: T0, toMs: T0 + 1000, min: 1, max: 4 }]);
    expect(frozen.summary).toContain('2 samples');
    expect(code(execute(doc, 'snapshot_live_data', { id: 'src' }, ctx))).toBe('TWIN_SOURCE_KIND');
    expect(code(execute(doc, 'snapshot_live_data', { id: 'nope' }, ctx))).toBe('TWIN_SOURCE_UNKNOWN');
    expect(code(execute(withBroker, 'snapshot_live_data', { id: 'mq' }, withSeries(null)))).toBe('TWIN_STORE_UNAVAILABLE');
    const again = execute(frozen.document, 'snapshot_live_data', { id: 'mq' }, ctx);
    expect(again.document.twin?.sources['mq']?.batches).toHaveLength(1);
  });
});

describe('replay keeps the recorded samples, never the text or the live buffer', () => {
  const asSamples = (t: number, v: number): SeriesSamples => ({ tags: [{ tag: 'x', t: Float64Array.of(t), v: Float64Array.of(v) }] });
  const lastParams = (doc: { featureHistory: Array<{ params?: unknown }> }): Record<string, unknown> =>
    doc.featureHistory.at(-1)?.params as Record<string, unknown>;

  it('records the batch key instead of text / fileKey and replays to the same twin slice', () => {
    const port = memoryTimeSeries();
    const ctx = withSeries(port);
    const bound = execute(createEmptyDocument(), 'bind_data_source', { id: 'f', text: WIDE_CSV }, ctx).document;
    const refreshed = execute(
      bound,
      'refresh_data_source',
      { id: 'f', text: 'time,temp_a\n2026-11-29T00:00:00Z,5', append: true },
      ctx,
    ).document;
    for (const doc of [bound, refreshed]) {
      expect(lastParams(doc)['text']).toBeUndefined();
      expect(lastParams(doc)['fileKey']).toBeUndefined();
      expect(String(lastParams(doc)['batch'])).toMatch(/^[0-9a-f]{64}$/);
    }
    const replayed = execute(refreshed, 'replay_history', {}, ctx);
    expect(replayed.document.twin).toEqual(refreshed.twin);
    expect(JSON.stringify(refreshed.featureHistory)).not.toContain('temp_a,temp_b');
    expect(code(execute(createEmptyDocument(), 'bind_data_source', { id: 'f', batch: 'a'.repeat(64) }, ctx))).toBe(
      'TWIN_ASSET_UNAVAILABLE',
    );
  });

  it('snapshot_live_data records its key; a replay rebuilds from it while the live buffer changes', () => {
    const port = memoryTimeSeries();
    const ctx = withSeries(port);
    port.buffers.set('mq', asSamples(1000, 1));
    const bound = execute(
      createEmptyDocument(),
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1, topics: ['x'] } },
      ctx,
    );
    const frozen = execute(bound.document, 'snapshot_live_data', { id: 'mq' }, ctx);
    expect(lastParams(frozen.document)['key']).toMatch(/^[0-9a-f]{64}$/);
    port.buffers.set('mq', asSamples(2000, 99));
    const replayed = execute(frozen.document, 'replay_history', {}, ctx);
    expect(replayed.document.twin?.sources['mq']).toEqual(frozen.document.twin?.sources['mq']);
    expect(code(execute(bound.document, 'snapshot_live_data', { id: 'mq', key: 'b'.repeat(64) }, ctx))).toBe('TWIN_NO_LIVE_DATA');
    expect(code(execute(bound.document, 'snapshot_live_data', { id: 'mq', key: 'zz' }, ctx))).toBe('TWIN_NO_LIVE_DATA');
  });
});
