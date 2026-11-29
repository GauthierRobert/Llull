import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { documentWithLiveColours, colourOf } from '@core/geometry/liveColours';
import { createSeriesReader, readAt } from '@core/geometry/twinValues';
import { MINUTE, T0, colouredScenario, scenario } from '../../helpers/twinScenario';

const code = (result: { error?: { code: string } }): string | undefined => result.error?.code;

describe('set_tag_binding', () => {
  it('matches entities by the tag property (default) and stores the resolved ids', () => {
    const { doc, ctx, boxes } = scenario();
    const result = execute(doc, 'set_tag_binding', { sourceId: 'src', tag: 'temp_a' }, ctx);
    expect(result.affected[0]).toMatch(/^bind-/);
    expect(result.document.twin?.bindings[result.affected[0] as string]).toMatchObject({
      sourceId: 'src',
      tag: 'temp_a',
      entityIds: [boxes[0]],
    });
    expect(result.summary).toContain(boxes[0]);
  });

  it('accepts explicit entityIds with scale and offset, and replaces an existing binding id', () => {
    const { doc, ctx, boxes } = scenario();
    const first = execute(
      doc,
      'set_tag_binding',
      { id: 'b', sourceId: 'src', tag: 'temp_a', entityIds: [boxes[0], boxes[1]], scale: 2, offset: 1 },
      ctx,
    );
    expect(first.document.twin?.bindings['b']).toMatchObject({ entityIds: boxes, scale: 2, offset: 1 });
    expect(first.summary).toContain('raw * 2 + 1');
    const named = execute(first.document, 'set_tag_binding', { id: 'b', sourceId: 'src', tag: 'temp_b', byProperty: 'tag' }, ctx);
    expect(named.document.twin?.bindings['b']?.entityIds).toEqual([boxes[1]]);
    expect(Object.keys(named.document.twin?.bindings ?? {})).toEqual(['b']);
  });

  it('accepts any tag of a broker source', () => {
    const { doc, ctx, boxes } = scenario();
    const withBroker = execute(
      doc,
      'bind_data_source',
      { id: 'mq', kind: 'broker', broker: { host: 'localhost', port: 1883, topics: ['a'] } },
      ctx,
    ).document;
    const bound = execute(withBroker, 'set_tag_binding', { sourceId: 'mq', tag: 'pressure', entityIds: [boxes[0]] }, ctx);
    expect(bound.affected).toHaveLength(1);
  });

  it.each([
    ['unknown source', { sourceId: 'nope', tag: 'temp_a' }, 'TWIN_SOURCE_UNKNOWN'],
    ['unknown tag', { sourceId: 'src', tag: 'nope' }, 'TWIN_TAG_UNKNOWN'],
    ['unknown entity', { sourceId: 'src', tag: 'temp_a', entityIds: ['ghost'] }, 'TWIN_ENTITY_UNKNOWN'],
    ['no property match', { sourceId: 'src', tag: 'temp_a', byProperty: 'name' }, 'TWIN_NO_MATCH'],
    ['bad id', { sourceId: 'src', tag: 'temp_a', id: 'a b' }, 'TWIN_ID_INVALID'],
    ['infinite scale', { sourceId: 'src', tag: 'temp_a', scale: Infinity }, 'CMD_INVALID_PARAMS'],
  ])('refuses %s', (_name, params, expected) => {
    const { doc, ctx } = scenario();
    const result = execute(doc, 'set_tag_binding', params, ctx);
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(doc);
  });

  it('is pure', () => {
    const { doc, ctx } = scenario();
    const before = JSON.stringify(doc);
    execute(doc, 'set_tag_binding', { sourceId: 'src', tag: 'temp_a' }, ctx);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('remove_tag_binding', () => {
  it('removes the binding and its id from colour maps; unknown id is a no-op', () => {
    const { doc, ctx } = colouredScenario();
    const mapped = execute(
      doc,
      'colour_by_live_value',
      { id: 'm2', preset: 'thermal', min: 0, max: 1, bindingIds: ['b_temp_a'] },
      ctx,
    ).document;
    const removed = execute(mapped, 'remove_tag_binding', { id: 'b_temp_a' }, ctx);
    expect(removed.affected).toEqual(['b_temp_a']);
    expect(removed.document.twin?.bindings['b_temp_a']).toBeUndefined();
    expect(removed.document.twin?.colourMaps['m2']?.bindingIds).toEqual([]);
    expect(removed.document.twin?.colourMaps['map']?.bindingIds).toBeUndefined();
    expect(code(execute(doc, 'remove_tag_binding', { id: 'nope' }, ctx))).toBe('TWIN_BINDING_UNKNOWN');
  });
});

describe('colour_by_live_value and clear_live_colours', () => {
  it('adds and activates a map; replaces one with the same id', () => {
    const { doc, ctx } = colouredScenario();
    expect(doc.twin?.activeColourMapId).toBe('map');
    const preset = execute(
      doc,
      'colour_by_live_value',
      { id: 'p', preset: 'diverging', min: -1, max: 1, interpolation: 'linear', staleAfterS: 30, name: 'dev' },
      ctx,
    );
    expect(preset.affected).toEqual(['p']);
    expect(preset.document.twin?.activeColourMapId).toBe('p');
    expect(preset.document.twin?.colourMaps['p']).toMatchObject({
      preset: 'diverging',
      interpolation: 'linear',
      staleAfterS: 30,
      name: 'dev',
      staleColour: '#808080',
    });
    const auto = execute(doc, 'colour_by_live_value', { preset: 'viridis', min: 0, max: 1 }, ctx);
    expect(auto.affected[0]).toMatch(/^cmap-/);
  });

  it.each([
    ['neither stops nor preset', {}],
    [
      'both',
      {
        stops: [
          { value: 0, colour: '#000000' },
          { value: 1, colour: '#ffffff' },
        ],
        preset: 'viridis',
        min: 0,
        max: 1,
      },
    ],
    ['one stop', { stops: [{ value: 0, colour: '#000000' }] }],
    ['17 stops', { stops: Array.from({ length: 17 }, (_, i) => ({ value: i, colour: '#000000' })) }],
    [
      'descending stops',
      {
        stops: [
          { value: 1, colour: '#000000' },
          { value: 0, colour: '#ffffff' },
        ],
      },
    ],
    [
      'bad stop colour',
      {
        stops: [
          { value: 0, colour: 'red' },
          { value: 1, colour: '#ffffff' },
        ],
      },
    ],
    ['preset without range', { preset: 'viridis' }],
    ['preset min >= max', { preset: 'viridis', min: 2, max: 2 }],
    ['bad stale colour', { preset: 'viridis', min: 0, max: 1, staleColour: 'x' }],
    ['bad staleAfterS', { preset: 'viridis', min: 0, max: 1, staleAfterS: -1 }],
  ])('refuses %s with TWIN_MAP_INVALID', (_name, params) => {
    const { doc, ctx } = colouredScenario();
    const result = execute(doc, 'colour_by_live_value', params, ctx);
    expect(code(result)).toBe('TWIN_MAP_INVALID');
    expect(result.document).toBe(doc);
  });

  it('refuses without bindings, with unknown bindings and a bad id', () => {
    const { doc, ctx } = scenario();
    expect(code(execute(doc, 'colour_by_live_value', { preset: 'viridis', min: 0, max: 1 }, ctx))).toBe('TWIN_NO_BINDINGS');
    const coloured = colouredScenario();
    expect(code(execute(coloured.doc, 'colour_by_live_value', { preset: 'viridis', min: 0, max: 1, bindingIds: ['x'] }, ctx))).toBe(
      'TWIN_BINDING_UNKNOWN',
    );
    expect(code(execute(coloured.doc, 'colour_by_live_value', { id: 'a b', preset: 'viridis', min: 0, max: 1 }, ctx))).toBe(
      'TWIN_ID_INVALID',
    );
  });

  it('clears the active map, optionally deleting maps; nothing to clear is a no-op', () => {
    const { doc, ctx } = colouredScenario();
    const cleared = execute(doc, 'clear_live_colours', {}, ctx);
    expect(cleared.document.twin?.activeColourMapId).toBeUndefined();
    expect(cleared.document.twin?.colourMaps['map']).toBeDefined();
    expect(cleared.affected).toEqual(['map']);
    const deleted = execute(doc, 'clear_live_colours', { deleteMaps: true }, ctx);
    expect(deleted.document.twin?.colourMaps).toEqual({});
    const again = execute(cleared.document, 'clear_live_colours', {}, ctx);
    expect(again.document).toBe(cleared.document);
    expect(again.affected).toEqual([]);
    const purge = execute(cleared.document, 'clear_live_colours', { deleteMaps: true }, ctx);
    expect(purge.affected).toEqual(['map']);
  });
});

describe('replay_time_range and clear_replay', () => {
  it('sets and clears the replay head', () => {
    const { doc, ctx } = colouredScenario();
    const set = execute(
      doc,
      'replay_time_range',
      { from: '2026-11-28T10:00:00Z', to: T0 + 2 * MINUTE, at: '2026-11-28T10:01:00Z', speed: 60 },
      ctx,
    );
    expect(set.document.twin?.playback).toEqual({ fromMs: T0, toMs: T0 + 2 * MINUTE, atMs: T0 + MINUTE, speed: 60 });
    const dflt = execute(doc, 'replay_time_range', { from: T0, to: T0 + MINUTE }, ctx);
    expect(dflt.document.twin?.playback).toMatchObject({ atMs: T0, speed: 1 });
    const cleared = execute(set.document, 'clear_replay', {}, ctx);
    expect(cleared.document.twin?.playback).toBeUndefined();
    expect(cleared.document.twin?.activeColourMapId).toBe('map');
    expect(execute(cleared.document, 'clear_replay', {}, ctx).document).toBe(cleared.document);
  });

  it.each([
    ['local from', { from: '2026-11-28T10:00:00', to: T0 }, 'TWIN_TIME_INVALID'],
    ['bad to', { from: T0, to: 'later' }, 'TWIN_TIME_INVALID'],
    ['bad at', { from: T0, to: T0 + 1, at: 'x' }, 'TWIN_TIME_INVALID'],
    ['from after to', { from: T0 + 5, to: T0 }, 'TWIN_PARAMS_INVALID'],
    ['at outside', { from: T0, to: T0 + 5, at: T0 + 9 }, 'TWIN_PARAMS_INVALID'],
    ['zero speed', { from: T0, to: T0 + 5, speed: 0 }, 'TWIN_PARAMS_INVALID'],
  ])('refuses %s', (_name, params, expected) => {
    const { doc, ctx } = colouredScenario();
    const result = execute(doc, 'replay_time_range', params, ctx);
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(doc);
  });
});

describe('live colours', () => {
  it('colours the bound entities at an explicit time, from the replay head, or from the latest sample', () => {
    const { doc, ctx, boxes, port } = colouredScenario();
    const [a, b] = boxes;
    const latest = documentWithLiveColours(doc, port, null);
    expect(latest.entities[a]?.color).toBe('#4d00b3');
    expect(latest.entities[b]?.color).toBe('#ff0000');
    const early = documentWithLiveColours(doc, port, T0 + 1);
    expect(early.entities[a]?.color).toBe('#1a00e6');
    expect(doc.entities[a]?.color).not.toBe(early.entities[a]?.color);
    const replay = execute(doc, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 + MINUTE }, ctx).document;
    expect(documentWithLiveColours(replay, port, null).entities[a]?.color).toBe('#3300cc');
    expect(documentWithLiveColours(replay, port, T0).entities[a]?.color).toBe('#1a00e6');
    const before = documentWithLiveColours(doc, port, T0 - MINUTE);
    expect(before.entities[a]?.color).toBe('#404040');
  });

  it('clears the appearance and face colours of painted entities, leaving others and the input alone', () => {
    const { doc, ctx, boxes, port } = colouredScenario();
    const styled = execute(doc, 'apply_appearance', { appearance: 'painted', entityIds: [boxes[0]], color: '#112233' }, ctx).document;
    expect(styled.entities[boxes[0]]?.appearance).toBeDefined();
    const painted = documentWithLiveColours(styled, port, null);
    expect(painted.entities[boxes[0]]?.appearance).toBeUndefined();
    expect(styled.entities[boxes[0]]?.appearance).toBeDefined();
    const partial = execute(
      styled,
      'colour_by_live_value',
      { id: 'only', bindingIds: ['b_temp_b'], preset: 'viridis', min: 0, max: 300 },
      ctx,
    ).document;
    expect(documentWithLiveColours(partial, port, null).entities[boxes[0]]).toBe(partial.entities[boxes[0]]);
  });

  it('returns the same document without a map, a port, or entities to paint', () => {
    const { doc, ctx, port } = colouredScenario();
    expect(documentWithLiveColours(doc, null, null)).toBe(doc);
    const cleared = execute(doc, 'clear_live_colours', {}, ctx).document;
    expect(documentWithLiveColours(cleared, port, null)).toBe(cleared);
    const none = { ...doc, entities: {}, order: [] };
    expect(documentWithLiveColours(none, port, null)).toBe(none);
    expect(documentWithLiveColours({ ...doc, twin: undefined } as never, port, null)).toBeDefined();
  });

  it('marks stale and no-data values with their colours; reads linear and held samples', () => {
    const { doc, ctx, boxes, port } = colouredScenario();
    const stale = execute(
      doc,
      'colour_by_live_value',
      {
        id: 's',
        stops: [
          { value: 0, colour: '#000000' },
          { value: 300, colour: '#ffffff' },
        ],
        staleAfterS: 30,
        staleColour: '#123456',
      },
      ctx,
    ).document;
    const painted = documentWithLiveColours(stale, port, null);
    expect(painted.entities[boxes[0]]?.color).not.toBe('#123456');
    expect(painted.entities[boxes[1]]?.color).toBe('#123456');
    const reader = createSeriesReader(stale.twin, port);
    const series = reader.series('src', 'temp_a');
    expect(series).not.toBeNull();
    expect(readAt(series!, T0 + 30_000, 'linear')).toEqual({ value: 15, sampleMs: T0 });
    expect(readAt(series!, T0 + 30_000, 'sample_hold')).toEqual({ value: 10, sampleMs: T0 });
    expect(readAt(series!, T0 + 10 * MINUTE, 'linear')).toEqual({ value: 30, sampleMs: T0 + 2 * MINUTE });
    expect(readAt(series!, T0 - 1, 'linear')).toBeNull();
    expect(reader.series('nope', 'x')).toBeNull();
  });

  it('colourOf blends stops, clamps, and walks presets', () => {
    const { doc } = colouredScenario();
    const map = doc.twin!.colourMaps['map']!;
    expect(colourOf(map, -5)).toBe('#0000ff');
    expect(colourOf(map, 500)).toBe('#ff0000');
    expect(colourOf(map, 50)).toBe('#800080');
    const preset = { ...map, preset: 'viridis', min: 0, max: 10 } as never;
    expect(colourOf(preset, 0)).toBe('#440154');
    expect(colourOf(preset, 10)).toBe('#fde725');
    expect(colourOf(preset, 99)).toBe('#fde725');
    const empty = { ...map, stops: [] } as never;
    expect(colourOf(empty, 1)).toBe(map.noDataColour);
  });
});
