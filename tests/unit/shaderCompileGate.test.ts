import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { installAsyncShaderCompile } from '@ui/viewport/3d/shaderCompileGate';

/** A renderer stand-in: `compile` gives each new material a program that links when `link(material)` is called. */
interface FakeRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly frames: string[][];
  readonly compiled: THREE.Material[];
  readonly link: (material: THREE.Material) => void;
  /** Materials whose program locations were fetched (`getUniforms`), in order. */
  readonly warmed: THREE.Material[];
  /** three's reference count of each material's program (1 = the material's own reference). */
  readonly usedTimes: (material: THREE.Material) => number | undefined;
}

function fakeRenderer(): FakeRenderer {
  const linked = new Set<THREE.Material>();
  const state = new Map<THREE.Material, { programs: Map<string, { isReady(): boolean; getUniforms(): unknown; usedTimes: number }> }>();
  const warmed: THREE.Material[] = [];
  const frames: string[][] = [];
  const compiled: THREE.Material[] = [];
  const renderer = {
    properties: { get: (material: THREE.Material) => state.get(material) ?? {} },
    shadowMap: { enabled: false, type: 0 },
    compile(root: THREE.Object3D) {
      root.traverse((object) => {
        const material = (object as THREE.Mesh).material as THREE.Material;
        compiled.push(material);
        if (!state.has(material))
          state.set(material, {
            programs: new Map([
              ['p', { isReady: () => linked.has(material), getUniforms: () => void warmed.push(material), usedTimes: 1 }],
            ]),
          });
      });
      return new Set<THREE.Material>();
    },
    render(scene: THREE.Scene) {
      const drawn: string[] = [];
      scene.traverseVisible((object) => void ((object as THREE.Mesh).isMesh === true && drawn.push(object.name)));
      frames.push(drawn);
    },
  };
  return {
    renderer: renderer as unknown as THREE.WebGLRenderer,
    frames,
    compiled,
    link: (material: THREE.Material) => linked.add(material),
    warmed,
    usedTimes: (material) => state.get(material)?.programs.get('p')?.usedTimes,
  };
}

const mesh = (name: string, material: THREE.Material): THREE.Mesh =>
  Object.assign(new THREE.Mesh(new THREE.BufferGeometry(), material), { name });

describe('async shader compile gate', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('hides an object while its program links, shows it with a repaint, and never compiles a variant twice', () => {
    const { renderer, frames, compiled, link, warmed } = fakeRenderer();
    const onReady = vi.fn();
    const scene = new THREE.Scene();
    const uninstall = installAsyncShaderCompile(renderer, scene, onReady);
    const steel = new THREE.MeshStandardMaterial();
    scene.add(mesh('a', steel), mesh('b', steel));
    const camera = new THREE.PerspectiveCamera();

    renderer.render(scene, camera);
    expect(frames.at(-1)).toEqual([]);
    expect(compiled).toEqual([steel]);
    expect(scene.children.every((child) => child.visible)).toBe(true);

    vi.advanceTimersByTime(50);
    expect(onReady).not.toHaveBeenCalled();
    link(steel);
    expect(warmed).toEqual([]);
    vi.advanceTimersByTime(10);
    expect(onReady).toHaveBeenCalledTimes(1);
    // The poll fetched the linked program's locations, so the frame that first draws it does not.
    expect(warmed).toEqual([steel]);
    renderer.render(scene, camera);
    expect(frames.at(-1)).toEqual(['a', 'b']);

    scene.add(mesh('c', steel));
    renderer.render(scene, camera);
    expect(frames.at(-1)).toEqual(['a', 'b', 'c']);
    expect(compiled).toEqual([steel]);

    uninstall();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('draws at once an object whose program is already linked, and keeps a hidden object hidden by its owner', () => {
    const { renderer, frames, link } = fakeRenderer();
    const scene = new THREE.Scene();
    installAsyncShaderCompile(renderer, scene, () => {});
    const ready = new THREE.MeshBasicMaterial();
    link(ready);
    const off = mesh('off', new THREE.MeshBasicMaterial());
    off.visible = false;
    scene.add(mesh('ready', ready), off);
    renderer.render(scene, new THREE.PerspectiveCamera());
    expect(frames.at(-1)).toEqual(['ready']);
    expect(off.visible).toBe(false);
  });

  it('holds one extra reference on every program it prepared, so three keeps it while a hidden view drops its materials', () => {
    const { renderer, link, usedTimes } = fakeRenderer();
    const scene = new THREE.Scene();
    installAsyncShaderCompile(renderer, scene, () => {});
    const ready = new THREE.MeshBasicMaterial();
    link(ready);
    const later = new THREE.MeshBasicMaterial();
    scene.add(mesh('ready', ready), mesh('later', later));
    renderer.render(scene, new THREE.PerspectiveCamera());
    expect(usedTimes(ready)).toBe(2);
    expect(usedTimes(later)).toBe(1); // still linking
    link(later);
    vi.advanceTimersByTime(20);
    scene.add(mesh('again', ready));
    renderer.render(scene, new THREE.PerspectiveCamera());
    expect([usedTimes(ready), usedTimes(later)]).toEqual([2, 2]);
  });
});

describe('async shader compile gate, variants', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('compiles again when an object gains instance colours (another program for the same material)', () => {
    const { renderer, compiled, link } = fakeRenderer();
    const scene = new THREE.Scene();
    installAsyncShaderCompile(renderer, scene, () => {});
    const paint = new THREE.MeshStandardMaterial();
    const bucket = Object.assign(new THREE.InstancedMesh(new THREE.BufferGeometry(), paint, 2), { name: 'bucket' });
    scene.add(bucket);
    const camera = new THREE.PerspectiveCamera();
    renderer.render(scene, camera);
    link(paint);
    renderer.render(scene, camera);
    expect(compiled).toEqual([paint]);
    bucket.setColorAt(0, new THREE.Color('red'));
    renderer.render(scene, camera);
    expect(compiled).toEqual([paint, paint]);
  });
});

describe('async shader compile gate, scenes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('renders another scene (an environment bake) complete, and holds the last frame while a scene-wide change relinks', () => {
    const { renderer, frames, compiled, link } = fakeRenderer();
    const scene = new THREE.Scene();
    const onReady = vi.fn();
    installAsyncShaderCompile(renderer, scene, onReady);
    const camera = new THREE.PerspectiveCamera();

    const bake = new THREE.Scene();
    bake.add(mesh('panel', new THREE.MeshBasicMaterial()));
    renderer.render(bake, camera);
    expect(frames.at(-1)).toEqual(['panel']);
    expect(compiled).toEqual([]);

    const paint = new THREE.MeshStandardMaterial();
    scene.add(mesh('tank', paint));
    renderer.render(scene, camera);
    link(paint);
    vi.advanceTimersByTime(10);
    renderer.render(scene, camera);
    expect(frames).toHaveLength(3);
    expect(frames.at(-1)).toEqual(['tank']);

    // The environment map arrives: every material gets another program (here: one the fake reports linking until `relink`).
    scene.environment = new THREE.Texture();
    const pending = { linked: false };
    (renderer as unknown as { properties: { get: (m: THREE.Material) => unknown } }).properties.get = () => ({
      programs: new Map([['p2', { isReady: () => pending.linked }]]),
    });
    renderer.render(scene, camera);
    expect(frames).toHaveLength(3);
    expect(compiled).toEqual([paint, paint]);
    pending.linked = true;
    vi.advanceTimersByTime(10);
    expect(onReady).toHaveBeenCalled();
    renderer.render(scene, camera);
    expect(frames.at(-1)).toEqual(['tank']);
  });
});
