// Asynchronous shader compilation (the game technique of never stalling a frame on a pipeline compile): the first frame that drew a new
// material variant linked its shader program synchronously in `getUniforms` (~115 ms per program on ANGLE / D3D11, ~3.5 s for the 30
// programs of a plant, all in one frame). The gate wraps `renderer.render`: a new (material, variant) is compiled first (three's
// `compile`, which only starts the link under KHR_parallel_shader_compile), and an object whose program is still linking is hidden until
// a poll finds it ready, then shown with a repaint. A scene-wide change (environment map, lights, fog) gives every material a new program:
// then the last frame stays on screen until they are linked. Only the canvas's own scene is gated: an offscreen scene (the environment
// bake, a PMREM pass) must render complete. Without the extension every program reports ready at once: the old behaviour.

import type * as THREE from 'three';

type Drawable = THREE.Object3D & { readonly material: THREE.Material | THREE.Material[]; readonly geometry?: THREE.BufferGeometry };

/** The part of three's per-material renderer state read here (`renderer.properties.get(material)`). */
interface GateProgram {
  isReady(): boolean;
  getUniforms?(): unknown;
  getAttributes?(): unknown;
  /** three's reference count: the program is deleted when it drops to 0. */
  usedTimes?: number;
}

interface MaterialProgramState {
  readonly programs?: ReadonlyMap<string, GateProgram>;
}

/**
 * Programs held for the life of their GL context, as a game keeps its shader cache: three deletes a program once no material uses it, and a
 * kept-alive view (ViewportStack) loses most of its materials' references when hidden (effect cleanups dispose them), so showing it again
 * would link the same programs again (~0.1-0.4 s each on ANGLE). The extra reference keeps them; there are a few dozen per canvas.
 */
const pinned = new WeakSet<GateProgram>();

function pin(program: GateProgram): void {
  if (pinned.has(program) || program.usedTimes === undefined) return;
  pinned.add(program);
  program.usedTimes += 1;
}

const POLL_MS = 10;

/**
 * Milliseconds of uniform / attribute lookups per poll. A linked program still fetches its locations on first use (synchronous GL
 * queries: ~100 ms for the programs of a plant in the frame that first draws them on a new canvas); the poll fetches them when the
 * program is ready, a few per tick, and the material waits until its turn.
 */
const WARM_BUDGET_MS = 6;

const isDrawable = (object: THREE.Object3D): object is Drawable =>
  'material' in object &&
  ((object as THREE.Mesh).isMesh === true || (object as THREE.Line).isLine === true || (object as THREE.Points).isPoints === true);

const materialsOf = (object: Drawable): THREE.Material[] => (Array.isArray(object.material) ? object.material : [object.material]);

function hasMorphs(geometry: THREE.BufferGeometry | undefined): boolean {
  if (geometry === undefined) return false;
  for (const _name in geometry.morphAttributes) return true;
  return false;
}

/**
 * The object traits that pick another program for the same material (three's program key reads them from the object), as bits:
 * instanced 1, colour attribute 2, instance colours 4, skinned 8, morph targets 16. Read for every drawable on every frame: no allocation.
 */
function variantOf(object: Drawable): number {
  const instanced = (object as THREE.InstancedMesh).isInstancedMesh === true;
  return (
    (instanced ? 1 : 0) |
    (object.geometry?.attributes['color'] !== undefined ? 2 : 0) |
    (instanced && (object as THREE.InstancedMesh).instanceColor !== null ? 4 : 0) |
    ((object as THREE.SkinnedMesh).isSkinnedMesh === true ? 8 : 0) |
    (hasMorphs(object.geometry) ? 16 : 0)
  );
}

/** The scene state that is part of every program key: environment map, fog, shadow maps and the lights by type. */
function sceneKeyOf(renderer: THREE.WebGLRenderer, scene: THREE.Scene, lights: ReadonlyMap<string, number>): string {
  const environment = scene.environment?.uuid ?? '';
  const fog = scene.fog === null ? '' : scene.fog.constructor.name;
  const counts = [...lights].map(([type, count]) => `${type}${count}`).join(',');
  return `${environment}|${fog}|${renderer.shadowMap.enabled ? renderer.shadowMap.type : 'off'}|${counts}`;
}

/**
 * Wraps `renderer.render` so new material variants of `root` compile without stalling a frame; `onReady` runs when what waited can be
 * drawn. Returns the uninstall function (restores `render`).
 * @invariant an object is hidden only while a program of one of its materials is still linking, and gets its own `visible` back after
 *   every render; a scene other than `root` renders untouched
 */
export function installAsyncShaderCompile(renderer: THREE.WebGLRenderer, root: THREE.Scene, onReady: () => void): () => void {
  const render = renderer.render;
  let compiledVariants = new WeakMap<THREE.Material, Set<number>>();
  let sceneKey: string | undefined;
  /** A scene-wide change is linking: the last frame stays on screen. */
  let holding = false;
  /** What each object was last checked with: its material and variant (an instance colour or a colour attribute can appear later). */
  let seen = new WeakMap<THREE.Object3D, { readonly material: THREE.Material | THREE.Material[]; readonly variant: number }>();
  /** Materials with a program still linking -> the objects hidden for them. */
  const linking = new Map<THREE.Material, Set<THREE.Object3D>>();
  let poll: ReturnType<typeof setTimeout> | undefined;
  let installed = true;

  const ready = (material: THREE.Material): boolean => {
    const programs = (renderer.properties.get(material) as MaterialProgramState).programs;
    if (programs === undefined) return true;
    for (const program of programs.values()) if (!program.isReady()) return false;
    return true;
  };

  /** Fetches the locations of `material`'s programs now (cached by three), so its first draw does not. */
  const warm = (material: THREE.Material): void => {
    const programs = (renderer.properties.get(material) as MaterialProgramState).programs;
    if (programs === undefined) return;
    for (const program of programs.values()) {
      program.getUniforms?.();
      program.getAttributes?.();
      pin(program);
    }
  };

  const check = (): void => {
    poll = undefined;
    if (!installed) return;
    let shown = false;
    const start = performance.now();
    for (const material of [...linking.keys()]) {
      if (performance.now() - start > WARM_BUDGET_MS) break;
      if (!ready(material)) continue;
      warm(material);
      linking.delete(material);
      shown = true;
    }
    if (linking.size > 0) poll = setTimeout(check, POLL_MS);
    else holding = false;
    if (shown) onReady();
  };

  /** Reused per frame (cleared at the start of `collect`). */
  const drawables: Drawable[] = [];

  const collect = (scene: THREE.Scene, camera: THREE.Camera): void => {
    // One walk per frame: the lights for the scene key, the drawables for the variant check below.
    const lights = new Map<string, number>();
    drawables.length = 0;
    scene.traverseVisible((object) => {
      if (isDrawable(object)) drawables.push(object);
      else if ((object as THREE.Light).isLight === true) {
        const type = `${object.type}${object.castShadow ? 's' : ''}`;
        lights.set(type, (lights.get(type) ?? 0) + 1);
      }
    });
    const key = sceneKeyOf(renderer, scene, lights);
    if (sceneKey !== undefined && key !== sceneKey) {
      seen = new WeakMap();
      compiledVariants = new WeakMap();
      holding = true;
    }
    sceneKey = key;
    const added: Drawable[] = [];
    const representatives: Drawable[] = [];
    for (const object of drawables) {
      const variant = variantOf(object);
      const last = seen.get(object);
      if (last !== undefined && last.material === object.material && last.variant === variant) continue;
      seen.set(object, { material: object.material, variant });
      added.push(object);
      for (const material of materialsOf(object)) {
        let variants = compiledVariants.get(material);
        if (variants === undefined) compiledVariants.set(material, (variants = new Set()));
        if (variants.has(variant)) continue;
        variants.add(variant);
        if (!representatives.includes(object)) representatives.push(object);
      }
    }
    if (added.length === 0) return;
    // `compile(root, camera, scene)` prepares the materials of `root`'s traversal with `scene`'s lights: here only the new variants.
    if (representatives.length > 0) {
      const root = { traverse: (visit: (object: THREE.Object3D) => void) => representatives.forEach(visit), traverseVisible: () => {} };
      renderer.compile(root as unknown as THREE.Object3D, camera, scene);
    }
    for (const object of added)
      for (const material of materialsOf(object)) {
        const waiting = linking.get(material) ?? (ready(material) ? undefined : new Set<THREE.Object3D>());
        if (waiting === undefined) {
          warm(material);
          continue;
        }
        waiting.add(object);
        linking.set(material, waiting);
      }
    if (linking.size === 0) holding = false;
    else if (poll === undefined) poll = setTimeout(check, POLL_MS);
  };

  renderer.render = (scene: THREE.Object3D, camera: THREE.Camera): void => {
    if (scene !== root) {
      render.call(renderer, scene, camera);
      return;
    }
    collect(root, camera);
    if (holding) return;
    const restore: THREE.Object3D[] = [];
    for (const objects of linking.values())
      for (const object of objects) {
        if (!object.visible) continue;
        object.visible = false;
        restore.push(object);
      }
    try {
      render.call(renderer, scene, camera);
    } finally {
      for (const object of restore) object.visible = true;
    }
  };

  return () => {
    installed = false;
    if (poll !== undefined) clearTimeout(poll);
    renderer.render = render;
  };
}
