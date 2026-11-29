/** RV-M7 review fixes: over-budget routing of a painted render_view, live paint of every render_animation source, replay end time, TWIN_STORE_UNAVAILABLE. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type MeshSolidEntity } from '@core/model/types';
import { documentWithLiveColours } from '@core/geometry/liveColours';
import { MINUTE, T0, colouredScenario } from '../../helpers/twinScenario';
import { withSeries } from '../../helpers/memoryTimeSeries';
import type { AnimationData } from '../renderAnimationFixtures';

const warningCodes = (result: { data?: unknown }): string[] =>
  ((result.data as { warnings?: { code: string }[] }).warnings ?? []).map((w) => w.code);

describe('render_view over budget with an active colour map', () => {
  it('warns RENDER_BUDGET_EXCEEDED, keeps the input document and still paints', () => {
    const { doc, ctx } = colouredScenario();
    const triangles = 3000;
    const positions: number[] = [];
    const indices: number[] = [];
    for (let t = 0; t < triangles; t++) {
      const x = 5 + (t % 60) * 0.1;
      const y = Math.floor(t / 60) * 0.1;
      positions.push(x, y, 0, x + 0.1, y, 0, x, y + 0.1, 0.1);
      indices.push(3 * t, 3 * t + 1, 3 * t + 2);
    }
    const mesh: MeshSolidEntity = {
      id: 'dense',
      kind: 'mesh',
      position: [0, 0, 0],
      rotation: [0, 0, 0],
      layerId: 'layer-default',
      color: '#ffffff',
      mesh: { positions, indices },
    };
    const dense: CadDocument = { ...doc, entities: { ...doc.entities, dense: mesh }, order: [...doc.order, 'dense'] };
    const params = { mode: 'vector', width: 200, height: 150, maxPolygons: 500, dataTime: T0 } as const;
    const result = execute(dense, 'render_view', params, ctx);
    expect(result.document).toBe(dense);
    expect(warningCodes(result)).toContain('RENDER_BUDGET_EXCEEDED');
    expect(result.summary).toContain('RENDER_BUDGET_EXCEEDED');
    const unpainted = execute(dense, 'render_view', { ...params, dataTime: T0 + 2 * MINUTE }, ctx);
    expect((result.data as { svg: string }).svg).not.toBe((unpainted.data as { svg: string }).svg);
  });
});

describe('TWIN_STORE_UNAVAILABLE', () => {
  it('is a warning of render_view and render_realistic when a map is active but the host has no store', () => {
    const { doc } = colouredScenario();
    const view = execute(doc, 'render_view', { mode: 'vector', width: 100, height: 80 }, withSeries(null));
    expect(warningCodes(view)).toContain('TWIN_STORE_UNAVAILABLE');
    expect(view.summary).toContain('TWIN_STORE_UNAVAILABLE');
    expect(view.document).toBe(doc);
    const { doc: withStore, ctx } = colouredScenario();
    expect(warningCodes(execute(withStore, 'render_view', { mode: 'vector', width: 100, height: 80 }, ctx))).not.toContain(
      'TWIN_STORE_UNAVAILABLE',
    );
    const plain = createEmptyDocument();
    expect(warningCodes(execute(plain, 'render_view', { width: 100, height: 80 }, withSeries(null)))).not.toContain(
      'TWIN_STORE_UNAVAILABLE',
    );
  });

  it('is a warning of render_animation for a non-replay source', () => {
    const { doc } = colouredScenario();
    const result = execute(
      doc,
      'render_animation',
      { source: { kind: 'still', duration: 0.5 }, camera: { orbit: { turns: 1 } }, format: 'frames', width: 64, height: 64, fps: 2 },
      withSeries(null),
    );
    expect(result.rejected).toBeUndefined();
    expect((result.data as AnimationData).warnings.map((w) => w.code)).toContain('TWIN_STORE_UNAVAILABLE');
  });
});

describe('render_animation paints the live colour map for every source', () => {
  const base = { format: 'frames', width: 96, height: 64, fps: 2 } as const;
  const still = { source: { kind: 'still', duration: 1 }, camera: { orbit: { turns: 1 } } } as const;

  it('a still source with an active map draws the bound colours at dataTime (and none without a map)', () => {
    const { doc, ctx, port } = colouredScenario();
    const plain = execute(doc, 'clear_live_colours', {}, ctx).document;
    const early = execute(doc, 'render_animation', { ...base, ...still, dataTime: T0 }, ctx);
    const late = execute(doc, 'render_animation', { ...base, ...still, dataTime: T0 + 2 * MINUTE }, ctx);
    const none = execute(plain, 'render_animation', { ...base, ...still }, ctx);
    const hashes = (r: { data?: unknown }): string[] => (r.data as AnimationData).frameSha256 ?? [];
    expect(early.document).toBe(doc);
    expect(hashes(early)).not.toEqual(hashes(late));
    expect(hashes(early)).not.toEqual(hashes(none));
    const painted = documentWithLiveColours(doc, port, T0);
    const manual = execute(painted, 'render_animation', { ...base, ...still }, withSeries(null));
    expect(hashes(manual)).toEqual(hashes(early));
  });

  it('a keyframes source paints at the replay head by default', () => {
    const { doc, ctx } = colouredScenario();
    const box = doc.order[0] as string;
    const keyed = execute(doc, 'add_keyframe', { targetId: box, property: 'position', t: 0, value: [0, 0, 0] }, ctx).document;
    const moved = execute(keyed, 'add_keyframe', { targetId: box, property: 'position', t: 1, value: [3, 0, 0] }, ctx).document;
    const params = { ...base, source: { kind: 'keyframes' } } as const;
    const hashes = (d: typeof moved): string[] => (execute(d, 'render_animation', params, ctx).data as AnimationData).frameSha256 ?? [];
    const head = execute(moved, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 }, ctx).document;
    const end = execute(moved, 'replay_time_range', { from: T0, to: T0 + 2 * MINUTE, at: T0 + 2 * MINUTE }, ctx).document;
    expect(hashes(head)).not.toEqual(hashes(end));
  });

  it('refuses a bad dataTime', () => {
    const { doc, ctx } = colouredScenario();
    const result = execute(doc, 'render_animation', { ...base, ...still, dataTime: 'soon' }, ctx);
    expect(result.error?.code).toBe('TWIN_TIME_INVALID');
    expect(result.document).toBe(doc);
  });
});

describe('replay source end time', () => {
  it('shows `to` on the last frame when the duration is not a whole number of frames (1.05 s at 10 fps)', () => {
    const { doc, ctx } = colouredScenario();
    const params = { format: 'frames', width: 96, height: 64, fps: 10 } as const;
    const run = (duration: number): string[] =>
      (
        execute(doc, 'render_animation', { ...params, source: { kind: 'replay', duration, from: T0, to: T0 + 2 * MINUTE } }, ctx)
          .data as AnimationData
      ).frameSha256 ?? [];
    const odd = run(1.05);
    const exact = run(1);
    expect(odd).toHaveLength(11);
    expect(odd[10]).toBe(exact[10]);
    expect(odd[0]).toBe(exact[0]);
  });
});
