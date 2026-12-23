import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { RasterPort } from '@core/model/raster';
import type { CommandResult } from '@core/commands/types';

const doc = execute(createEmptyDocument(), 'add_box', { size: [10, 10, 10] }).document;

function port(broken = false): { readonly raster: RasterPort; readonly engines: string[] } {
  const engines: string[] = [];
  return {
    engines,
    raster: {
      render(scene, engine) {
        engines.push(engine);
        if (broken) return { ok: false, code: 'NATIVE_JOB_FAILED', message: 'device lost' };
        const rgba = new Uint8Array(scene.width * scene.height * 4).fill(200);
        return { ok: true, image: { rgba, engine: 'native-gpu', device: 'Test GPU', deterministic: false, version: 't' } };
      },
    },
  };
}

const view = (raster: RasterPort | null, params: Record<string, unknown> = {}): CommandResult =>
  execute(doc, 'render_view', { width: 64, height: 64, ...params }, { ...defaultContext(), raster });

describe('the renderer of a render_view that names none', () => {
  it('is the GPU raster when the host has one', () => {
    const { raster, engines } = port();
    expect(view(raster).data).toMatchObject({ renderer: 'native', engine: 'native-gpu', device: 'Test GPU' });
    expect(engines).toEqual(['gpu']);
  });

  it('is the reference raster without a native raster, when asked for, and for what the GPU does not draw', () => {
    expect(view(null).data).toMatchObject({ renderer: 'reference' });
    for (const params of [{ renderer: 'reference' }, { mode: 'vector' }, { look: 'presentation' }]) {
      const { raster, engines } = port();
      expect(view(raster, params).data).toMatchObject({ renderer: 'reference' });
      expect(engines).toEqual([]);
    }
  });

  it('falls back to the reference raster when the native one fails, and says so', () => {
    const result = view(port(true).raster);
    expect(result.error).toBeUndefined();
    expect(result.data).toMatchObject({ renderer: 'reference' });
    expect(result.summary).toMatch(/Drawn by the reference raster, not the native one: .*NATIVE_JOB_FAILED — device lost/);
  });

  it('does not draw again when the video encoder is what is missing', () => {
    const { raster, engines } = port();
    const params = {
      source: { kind: 'still', duration: 1 },
      camera: { orbit: { turns: 1 } },
      fps: 2,
      width: 64,
      height: 64,
      format: 'mp4',
    };
    const result = execute(doc, 'render_animation', params, { ...defaultContext(), raster, media: null });
    expect(result.error).toMatchObject({ code: 'NATIVE_TOOL_MISSING', paths: ['format'] });
    expect(result.summary).not.toContain('reference raster');
    expect(engines).toEqual([]);
  });

  it('never falls back when native was asked for', () => {
    expect(view(port(true).raster, { renderer: 'native' }).error?.code).toBe('NATIVE_JOB_FAILED');
  });
});
