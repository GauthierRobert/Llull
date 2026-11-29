import { describe, expect, it, vi } from 'vitest';
import { legendGradient, legendOf, liveTintsFromRows, parseSampleRows } from '@ui/panels/twin/liveTints';
import { advanceHead, bindingValueRange, dataRangeOf } from '@ui/panels/twin/dataRange';
import { latestWins } from '@ui/viewport/3d/twin/latestWins';
import { sampleAt } from '@ui/viewport/3d/twin/LiveColourSync';
import { advanceKeyframeTime, keyTimesOf, keyedColours, keyedSubdocument } from '@ui/viewport/3d/keyframes/keyframePlayback';
import { useTintStore } from '@ui/store/tintStore';
import { documentAtKeyframes } from '@core/geometry/keyframePose';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { colouredScenario } from '../helpers/twinScenario';

describe('live colour override mapping', () => {
  const rows = [
    { entityId: 'a', tag: 't', value: 1, stale: false, colour: '#ff0000' },
    { entityId: 'b', tag: 't', value: 2, stale: true, colour: '#808080' },
    { entityId: 'c', tag: 't', value: null, stale: true, colour: null },
    { entityId: 'd', tag: 't', value: 4, stale: false, colour: null },
  ];

  it('maps rows to colours, stale entities take the stale colour, colourless fresh rows paint nothing', () => {
    const tints = liveTintsFromRows(rows, '#111111');
    expect([...tints]).toEqual([
      ['a', '#ff0000'],
      ['b', '#808080'],
      ['c', '#111111'],
    ]);
    expect(liveTintsFromRows(rows, undefined).has('c')).toBe(false);
  });

  it('parses a sample_live_values reply and rejects anything else', () => {
    expect(parseSampleRows({ rows: [{ entityId: 'a', tag: 't', value: 1, stale: false, colour: '#fff000' }, { nope: 1 }] })).toEqual([
      { entityId: 'a', tag: 't', value: 1, stale: false, colour: '#fff000' },
    ]);
    expect(parseSampleRows(null)).toBeNull();
    expect(parseSampleRows({ rows: 3 })).toBeNull();
  });

  it('the live layer wins over keyframe, overlay and profile tints; clearing it restores the rest', () => {
    const store = useTintStore.getState();
    store.setProfileTints(new Map([['x', '#000001']]));
    store.setKeyframeTints(
      new Map([
        ['x', '#000002'],
        ['y', '#000002'],
      ]),
    );
    store.setLiveTints(new Map([['x', '#000003']]));
    expect(Object.fromEntries(useTintStore.getState().tints)).toEqual({ x: '#000003', y: '#000002' });
    store.setLiveTints(new Map());
    expect(Object.fromEntries(useTintStore.getState().tints)).toEqual({ x: '#000002', y: '#000002' });
  });

  it('builds the legend from the active map, null for a degenerate range', () => {
    const { doc } = colouredScenario();
    const legend = legendOf(doc.twin!.colourMaps['map']!);
    expect(legend?.min).toBe(0);
    expect(legend?.max).toBe(100);
    expect(legend?.stops[0]?.colour).toBe('#0000ff');
    expect(legend?.stops.at(-1)?.colour).toBe('#ff0000');
    expect(legendGradient(legend!)).toMatch(/^linear-gradient\(to right, #0000ff 0\.0%/);
    expect(
      legendOf({
        ...doc.twin!.colourMaps['map']!,
        stops: [
          { value: 1, colour: '#000000' },
          { value: 1, colour: '#ffffff' },
        ],
      }),
    ).toBeNull();
  });

  it('reads the data extent and the bound value range', () => {
    const { doc } = colouredScenario();
    expect(dataRangeOf(Object.values(doc.twin!.sources))).toEqual({
      fromMs: Date.UTC(2026, 10, 28, 10),
      toMs: Date.UTC(2026, 10, 28, 10, 2),
    });
    expect(dataRangeOf([])).toBeNull();
    expect(bindingValueRange(doc.twin!)).toEqual({ min: 10, max: 200 });
    expect(advanceHead(100, 100, 10, 1050)).toBe(1050);
    expect(advanceHead(100, 100, 1, 1050)).toBe(200);
  });

  it('samples at the replay head in replay mode, nothing in live mode', () => {
    expect(sampleAt(undefined, 5)).toBeUndefined();
    expect(sampleAt({ atMs: 10 }, null)).toBe(10);
    expect(sampleAt({ atMs: 10 }, 99)).toBe(99);
  });
});

describe('latestWins', () => {
  it('runs the first request, then only the newest of those that arrived meanwhile', async () => {
    const seen: number[] = [];
    let release: () => void = () => undefined;
    const job = vi.fn((arg: number): Promise<void> => {
      seen.push(arg);
      return new Promise<void>((resolve) => {
        release = resolve;
      });
    });
    const sampler = latestWins(job);
    sampler.request(1);
    sampler.request(2);
    sampler.request(3);
    expect(seen).toEqual([1]);
    release();
    await vi.waitFor(() => expect(seen).toEqual([1, 3]));
    release();
    await Promise.resolve();
    sampler.request(4);
    await vi.waitFor(() => expect(seen).toEqual([1, 3, 4]));
  });

  it('cancel drops the pending request and a failing job does not stop the loop', async () => {
    const seen: number[] = [];
    const sampler = latestWins((arg: number) => {
      seen.push(arg);
      return arg === 1 ? Promise.reject(new Error('boom')) : Promise.resolve();
    });
    sampler.request(1);
    sampler.request(2);
    sampler.cancel();
    await vi.waitFor(() => expect(seen).toEqual([1]));
    sampler.request(3);
    await vi.waitFor(() => expect(seen).toEqual([1, 3]));
  });
});

describe('keyframe playback helpers', () => {
  function keyed(): { doc: ReturnType<typeof createEmptyDocument>; ids: string[] } {
    let doc = createEmptyDocument();
    const ids: string[] = [];
    for (let i = 0; i < 3; i++) {
      const added = execute(doc, 'add_box', { size: [1, 1, 1] });
      ids.push(added.affected[0] as string);
      doc = added.document;
    }
    doc = execute(doc, 'add_keyframe', { targetId: ids[0], property: 'position', t: 0, value: [0, 0, 0] }).document;
    doc = execute(doc, 'add_keyframe', { targetId: ids[0], property: 'position', t: 2, value: [4, 0, 0] }).document;
    doc = execute(doc, 'add_keyframe', { targetId: ids[0], property: 'color', t: 0, value: '#000000' }).document;
    doc = execute(doc, 'add_keyframe', { targetId: ids[0], property: 'color', t: 2, value: '#ffffff' }).document;
    doc = execute(doc, 'add_keyframe', { targetId: ids[1], property: 'rotation', t: 1, value: [0, 0, 1] }).document;
    return { doc, ids };
  }

  it('loops the playhead over the span and holds without one', () => {
    expect(advanceKeyframeTime(1.5, 1, 2)).toBeCloseTo(0.5);
    expect(advanceKeyframeTime(0.5, 0.25, 2)).toBe(0.75);
    expect(advanceKeyframeTime(3, 1, 0)).toBe(3);
  });

  it('evaluates only the keyed entities and matches documentAtKeyframes of the whole document', () => {
    const { doc, ids } = keyed();
    const sub = keyedSubdocument(doc);
    expect(Object.keys(sub.entities).sort()).toEqual([ids[0], ids[1]].sort());
    const posed = documentAtKeyframes(sub, 1);
    expect(posed.entities[ids[0] as string]?.position).toEqual([2, 0, 0]);
    expect(posed.entities[ids[0] as string]?.position).toEqual(documentAtKeyframes(doc, 1).entities[ids[0] as string]?.position);
    expect(keyedColours(doc, posed).get(ids[0] as string)).toMatch(/^#[0-9a-f]{6}$/);
  });

  it('lists the key times of the selection, ascending and distinct', () => {
    const { doc, ids } = keyed();
    expect(keyTimesOf(doc, [ids[0] as string])).toEqual([0, 2]);
    expect(keyTimesOf(doc, [ids[0] as string, ids[1] as string])).toEqual([0, 1, 2]);
    expect(keyTimesOf(doc, [ids[2] as string])).toEqual([]);
  });
});
