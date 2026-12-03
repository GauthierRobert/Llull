import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { prewarmEnvironmentShaders } from '@ui/viewport/3d/prewarmEnvironmentShaders';

interface Compiled {
  readonly material: THREE.Material;
  readonly bound: unknown;
  readonly geometry: THREE.BufferGeometry;
}

function fakeRenderer(): { renderer: THREE.WebGLRenderer; compiled: Compiled[] } {
  const compiled: Compiled[] = [];
  let bound: unknown = null;
  const renderer = {
    compile: (mesh: THREE.Mesh) => void compiled.push({ material: mesh.material as THREE.Material, bound, geometry: mesh.geometry }),
    getRenderTarget: () => bound,
    setRenderTarget: (target: unknown) => void (bound = target),
  };
  return { renderer: renderer as unknown as THREE.WebGLRenderer, compiled };
}

/** A schedule the test runs by hand. */
function manual(): { schedule: (task: () => void) => () => void; run: () => void; cancelled: ReturnType<typeof vi.fn> } {
  const tasks: Array<() => void> = [];
  const cancelled = vi.fn();
  return { schedule: (task: () => void) => (tasks.push(task), cancelled), run: () => tasks.splice(0).forEach((task) => task()), cancelled };
}

describe('environment shader prewarm', () => {
  afterEach(() => vi.useRealTimers());

  it('compiles the prefilter programs as the bake draws them, after the frames settle, then releases them after the keep time', () => {
    vi.useFakeTimers();
    const { renderer, compiled } = fakeRenderer();
    const frames = manual();
    prewarmEnvironmentShaders(renderer, 1000, frames.schedule);
    const beforeFrames = compiled.length;
    frames.run();
    expect(beforeFrames).toBe(0);
    const bake = compiled.filter(({ geometry }) => geometry.getAttribute('outputDirection') !== undefined);
    expect(compiled.every(({ bound }) => bound instanceof THREE.WebGLRenderTarget)).toBe(true);
    expect(bake.map(({ material }) => material.name)).toEqual(['CubemapToCubeUV', 'PMREMGGXConvolution']);
    // Into the prefilter's own linear target, with its own plane geometry (both are in the program key); the canvas is bound again.
    expect(bake.every(({ bound }) => bound instanceof THREE.WebGLRenderTarget)).toBe(true);
    expect(bake.every(({ geometry }) => geometry.getAttribute('outputDirection') !== undefined)).toBe(true);
    expect(renderer.getRenderTarget()).toBeNull();
    const disposed = vi.fn();
    for (const { material } of bake) material.addEventListener('dispose', disposed);
    vi.advanceTimersByTime(999);
    expect(disposed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(disposed).toHaveBeenCalledTimes(2);
  });

  it('cancels the wait and releases once when the canvas goes away first', () => {
    const { renderer, compiled } = fakeRenderer();
    const frames = manual();
    const dispose = prewarmEnvironmentShaders(renderer, 1000, frames.schedule);
    dispose();
    dispose();
    expect(frames.cancelled).toHaveBeenCalledOnce();
    expect(compiled).toEqual([]);
  });
});
