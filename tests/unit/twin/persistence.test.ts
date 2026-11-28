import { describe, it, expect } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { colouredScenario } from '../../helpers/twinScenario';

type Patch = (current: unknown) => unknown;

function fullDocument(): CadDocument {
  const { doc, ctx } = colouredScenario();
  const withBroker = execute(
    doc,
    'bind_data_source',
    { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1883, topics: ['a'] } },
    ctx,
  ).document;
  const withStops = execute(
    withBroker,
    'colour_by_live_value',
    { id: 'p', preset: 'viridis', min: 0, max: 5, staleAfterS: 5 },
    ctx,
  ).document;
  return execute(withStops, 'replay_time_range', { from: 1, to: 9, at: 3 }, ctx).document;
}

function problem(path: string, value: unknown): string {
  const raw = JSON.parse(serializeDocument(fullDocument())) as Record<string, unknown>;
  const keys = ['document', 'twin', ...(path === '' ? [] : path.split('.'))];
  const last = keys.pop() as string;
  const parent = keys.reduce<Record<string, unknown>>((node, key) => node[key] as Record<string, unknown>, raw);
  if (value === undefined) delete parent[last];
  else parent[last] = typeof value === 'function' ? (value as Patch)(parent[last]) : value;
  try {
    deserializeDocument(JSON.stringify(raw));
  } catch (error) {
    return (error as Error).message;
  }
  return '';
}

describe('twin slice persistence', () => {
  it('round trips sources, bindings, colour maps, the active map and the replay head', () => {
    const doc = fullDocument();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.twin).toEqual(doc.twin);
    expect(Object.keys(loaded.twin?.sources ?? {})).toEqual(['src', 'mq']);
  });

  it('loads a document with no twin as before', () => {
    const { doc } = colouredScenario();
    const { twin: _twin, ...bare } = doc;
    expect(deserializeDocument(serializeDocument(bare)).twin).toBeUndefined();
  });

  it.each<[string, string, unknown, string]>([
    ['twin not an object', '', 3, 'twin must be an object'],
    ['sources not an object', 'sources', [], 'twin.sources must be an object'],
    ['source id mismatch', 'sources.src.id', 'other', "twin.sources['src'] must be an object whose id is 'src'"],
    ['bad source id', 'sources.a b', { id: 'a b' }, "twin.sources['a b']: the id must match"],
    ['bad kind', 'sources.src.kind', 'cloud', 'kind must be file or broker'],
    ['bad format', 'sources.src.format', 'xml', 'format must be csv or jsonl'],
    ['bad name', 'sources.src.name', 3, '.name must be a string'],
    ['bad columns', 'sources.src.columns', {}, 'columns.time must be a column name'],
    ['half long columns', 'sources.src.columns.tag', 'x', 'given together or not at all'],
    ['bad column type', 'sources.src.columns.tag', 3, 'columns.tag must be a column name'],
    ['bad path', 'sources.src.path', 3, '.path must be a string'],
    ['cloud broker', 'sources.mq.broker.host', 'mqtt.example.com', 'no cloud brokers'],
    ['broker missing', 'sources.mq.broker', undefined, '.broker must be an object'],
    ['broker port', 'sources.mq.broker.port', 0, 'broker.port'],
    ['broker topics', 'sources.mq.broker.topics', [], 'broker.topics'],
    ['broker payload', 'sources.mq.broker.payload', 'xml', 'broker.payload'],
    ['batch key', 'sources.src.batches', ['nothex'], 'batches must be a list of 64 lowercase hex keys'],
    ['tags not a list', 'sources.src.tags', 'x', '.tags must be a list'],
    ['tag stats shape', 'sources.src.tags.0', 3, 'must be an object with a tag name'],
    ['tag stats numbers', 'sources.src.tags.0.count', -1, 'integer count'],
    ['tag stats order', 'sources.src.tags.0.min', 10_000, 'must not exceed'],
    ['binding source', 'bindings.b_temp_a.sourceId', 'nope', 'sourceId must name an entry of twin.sources'],
    ['binding tag', 'bindings.b_temp_a.tag', '', '.tag must be a tag name'],
    ['binding entities', 'bindings.b_temp_a.entityIds', [1], 'entityIds must be a list'],
    ['binding scale', 'bindings.b_temp_a.scale', 'x', 'scale must be a finite number'],
    ['map name', 'colourMaps.map.name', 1, '.name must be a string'],
    ['map bindings', 'colourMaps.map.bindingIds', ['ghost'], 'bindingIds must name entries of twin.bindings'],
    ['map interpolation', 'colourMaps.map.interpolation', 'cubic', 'interpolation must be'],
    ['map stale', 'colourMaps.p.staleAfterS', 0, 'staleAfterS must be a positive number'],
    ['map colours', 'colourMaps.map.noDataColour', 'grey', 'staleColour and noDataColour must be #rrggbb'],
    ['map stops count', 'colourMaps.map.stops', (stops: unknown): unknown => [(stops as unknown[])[0]], 'stops must list 2..16 stops'],
    ['map stops shape', 'colourMaps.map.stops.0.colour', 'x', 'stops entries must be'],
    ['map stops order', 'colourMaps.map.stops.1.value', -5, 'strictly ascending'],
    ['map stops and preset', 'colourMaps.map.preset', 'viridis', 'both stops and a preset'],
    ['map neither', 'colourMaps.p.preset', 'rainbow', 'needs stops or a preset'],
    ['map preset range', 'colourMaps.p.min', 9, 'min must be below max'],
    ['active map', 'activeColourMapId', 'ghost', 'activeColourMapId must name an entry'],
    ['playback shape', 'playback', 3, 'twin.playback must be an object'],
    ['playback numbers', 'playback.atMs', 'x', 'finite fromMs'],
    ['playback range', 'playback.atMs', 99, 'inside the range'],
    ['playback speed', 'playback.speed', 0, 'speed must be positive'],
    ['oversized batches', 'sources.src.batches', Array<string>(10_001).fill('a'.repeat(64)), 'limit 10000'],
    ['oversized binding entities', 'bindings.b_temp_a.entityIds', Array.from({ length: 100_001 }, (_, i) => `e${i}`), 'limit 100000'],
  ])('refuses a malformed slice: %s', (_name, path, value, expected) => {
    expect(problem(path, value)).toContain(expected);
  });
});
