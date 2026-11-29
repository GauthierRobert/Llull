import { describe, it, expect } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { ExecutionContext } from '@core/commands/types';
import type { PathTraceScene } from '@core/model/pathTrace';
import { documentWithLiveColours } from '@core/geometry/liveColours';
import { createEmptyDocument } from '@core/model/types';
import { MINUTE, T0, colouredScenario } from '../../helpers/twinScenario';
import { withSeries } from '../../helpers/memoryTimeSeries';
import type { AnimationData } from '../renderAnimationFixtures';

const svgOf = (result: { data?: unknown }): string => (result.data as { svg: string }).svg;
const code = (result: { error?: { code: string } }): string | undefined => result.error?.code;

describe('render_view with live colours', () => {
  const view = { mode: 'vector', width: 200, height: 150 } as const;

  it('draws the bound entities in the map colours at dataTime, equal to the pre-painted document', () => {
    const { doc, ctx, port } = colouredScenario();
    const plain = execute(doc, 'clear_live_colours', {}, ctx);
    const early = execute(doc, 'render_view', { ...view, dataTime: T0 }, ctx);
    const late = execute(doc, 'render_view', { ...view, dataTime: '2026-11-28T10:02:00Z' }, ctx);
    expect(early.document).toBe(doc);
    expect(early.affected).toEqual([]);
    expect(svgOf(early)).not.toBe(svgOf(late));
    expect(svgOf(early)).not.toBe(svgOf(execute(plain.document, 'render_view', view, ctx)));
    const painted = documentWithLiveColours(doc, port, T0);
    expect(svgOf(early)).toBe(svgOf(execute(painted, 'render_view', { ...view, dataTime: undefined }, withSeries(null))));
  });

  it('uses the replay head without dataTime and the latest sample in live mode', () => {
    const { doc, ctx } = colouredScenario();
    const replay = execute(doc, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 }, ctx).document;
    expect(svgOf(execute(replay, 'render_view', view, ctx))).toBe(svgOf(execute(doc, 'render_view', { ...view, dataTime: T0 }, ctx)));
    expect(svgOf(execute(doc, 'render_view', view, ctx))).toBe(
      svgOf(execute(doc, 'render_view', { ...view, dataTime: T0 + 2 * MINUTE }, ctx)),
    );
  });

  it('refuses a dataTime that is no data time, and leaves documents without a twin alone', () => {
    const { doc, ctx } = colouredScenario();
    const bad = execute(doc, 'render_view', { ...view, dataTime: '10:00' }, ctx);
    expect(code(bad)).toBe('TWIN_TIME_INVALID');
    expect(bad.document).toBe(doc);
    const empty = createEmptyDocument();
    expect(execute(empty, 'render_view', view).document).toBe(empty);
  });
});

describe('render_realistic with live colours', () => {
  function sceneAt(dataTime: number | undefined): PathTraceScene {
    const { doc, ctx } = colouredScenario();
    let scene: PathTraceScene | undefined;
    const port: ExecutionContext['pathTrace'] = {
      render: (s) => {
        scene = s;
        return { ok: false, code: 'STOP', message: 'captured' };
      },
    };
    const run = execute(doc, 'render_realistic', { dataTime, width: 32, height: 32 }, { ...ctx, pathTrace: port });
    expect(run.document).toBe(doc);
    return scene as PathTraceScene;
  }

  it('hands the painted colours of the bound entities to the path tracer at dataTime', () => {
    const early = sceneAt(T0).job.materials.map((m) => m.baseColor);
    const late = sceneAt(T0 + 2 * MINUTE).job.materials.map((m) => m.baseColor);
    expect(JSON.stringify(early)).not.toBe(JSON.stringify(late));
  });

  it('refuses a bad dataTime', () => {
    const { doc, ctx } = colouredScenario();
    const result = execute(doc, 'render_realistic', { dataTime: 'soon' }, { ...defaultContext(), ...ctx });
    expect(code(result)).toBe('TWIN_TIME_INVALID');
  });
});

describe('render_animation source replay', () => {
  const base = { format: 'frames', width: 96, height: 64, fps: 2 } as const;
  const hashes = (data: AnimationData): string[] => data.frameSha256 ?? [];

  it('maps video time linearly to data time: the colours change over the video and hold at the end', () => {
    const { doc, ctx } = colouredScenario();
    const result = execute(
      doc,
      'render_animation',
      { ...base, source: { kind: 'replay', duration: 2, from: T0, to: T0 + 2 * MINUTE } },
      ctx,
    );
    expect(result.rejected).toBeUndefined();
    const data = result.data as AnimationData;
    expect(data.frames).toBe(5);
    const frames = hashes(data);
    expect(frames).toHaveLength(5);
    expect(new Set(frames).size).toBeGreaterThan(1);
    expect(frames[0]).not.toBe(frames[4]);
    expect(result.document).toBe(doc);
    const defaults = execute(doc, 'render_animation', { ...base, source: { kind: 'replay', duration: 2 } }, ctx);
    expect(hashes(defaults.data as AnimationData)).toEqual(frames);
    const replay = execute(doc, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE }, ctx).document;
    expect(
      hashes(execute(replay, 'render_animation', { ...base, source: { kind: 'replay', duration: 2 } }, ctx).data as AnimationData),
    ).toEqual(frames);
  });

  it.each([
    ['no store', { source: { kind: 'replay', duration: 1 } }, 'TWIN_STORE_UNAVAILABLE', 'nostore'],
    ['no active map', { source: { kind: 'replay', duration: 1 } }, 'TWIN_NO_COLOUR_MAP', 'nomap'],
    ['bad from', { source: { kind: 'replay', duration: 1, from: 'x', to: T0 } }, 'TWIN_TIME_INVALID', 'ok'],
    ['bad to', { source: { kind: 'replay', duration: 1, from: T0, to: 'x' } }, 'TWIN_TIME_INVALID', 'ok'],
    ['from after to', { source: { kind: 'replay', duration: 1, from: T0 + 1, to: T0 } }, 'TWIN_TIME_INVALID', 'ok'],
    ['overlays naming ids', { source: { kind: 'replay', duration: 1 }, overlays: { readouts: ['x'] } }, 'MOV_UNKNOWN_ID', 'ok'],
    ['no data range', { source: { kind: 'replay', duration: 1 } }, 'TWIN_NO_DATA', 'nodata'],
  ])('refuses %s with %s', (_name, params, expected, setup) => {
    const { doc, ctx } = colouredScenario();
    const target =
      setup === 'nomap'
        ? execute(doc, 'clear_live_colours', {}, ctx).document
        : setup === 'nodata'
          ? execute(doc, 'colour_by_live_value', { id: 'empty', preset: 'viridis', min: 0, max: 1, bindingIds: [] }, ctx).document
          : doc;
    const result = execute(target, 'render_animation', { ...base, ...params }, setup === 'nostore' ? withSeries(null) : ctx);
    expect(code(result)).toBe(expected);
    expect(result.document).toBe(target);
  });
});
