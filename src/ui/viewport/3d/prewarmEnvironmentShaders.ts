// Starts linking the environment prefilter's shader programs (cube map -> cube UV, GGX convolution) early, so the environment bake finds
// them linked in the renderer's program cache instead of linking them synchronously (~0.7 s on ANGLE / D3D11). A program is reused only
// when its whole key matches the bake's: so the private generator is sized like the procedural environment (256), compiles its own plane
// meshes into its own linear target, and waits two frames (the first render settles the shadow-map type, which is in the key). It is kept
// until the bake has reused its programs: disposing it at once would release them.

import * as THREE from 'three';

/** The environment's cube resolution (`<Environment resolution={256}>` in SceneLighting). */
const ENVIRONMENT_CUBE_SIZE = 256;
const KEEP_MS = 60_000;

/** The PMREMGenerator internals that build its materials and planes at a given size (three r17x-r18x). */
interface GeneratorInternals {
  _setSize?: (cubeSize: number) => void;
  _allocateTargets?: () => THREE.WebGLRenderTarget;
  _lodMeshes?: THREE.Mesh[];
  _ggxMaterial?: THREE.Material | null;
}

type Schedule = (task: () => void) => () => void;

const afterTwoFrames: Schedule = (task) => {
  let handle = requestAnimationFrame(() => (handle = requestAnimationFrame(task)));
  return () => cancelAnimationFrame(handle);
};

function compileWith(renderer: THREE.WebGLRenderer, generator: THREE.PMREMGenerator): THREE.WebGLRenderTarget | undefined {
  const internals = generator as unknown as GeneratorInternals;
  if (internals._setSize === undefined || internals._allocateTargets === undefined) {
    generator.compileCubemapShader();
    return undefined;
  }
  internals._setSize.call(generator, ENVIRONMENT_CUBE_SIZE);
  const target = internals._allocateTargets.call(generator);
  const plane = internals._lodMeshes?.[0];
  const camera = new THREE.OrthographicCamera();
  const previous = renderer.getRenderTarget();
  renderer.setRenderTarget(target);
  try {
    generator.compileCubemapShader(); // creates the cube-UV material; compiled again with the bake's plane geometry below
    const cubemap = (generator as unknown as { _cubemapMaterial?: THREE.Material | null })._cubemapMaterial;
    for (const material of [cubemap, internals._ggxMaterial]) {
      if (plane === undefined || material === undefined || material === null) continue;
      renderer.compile(new THREE.Mesh(plane.geometry, material), camera);
    }
  } finally {
    renderer.setRenderTarget(previous);
  }
  return target;
}

/** Returns the cleanup (disposes the generator now if the canvas goes away first). */
export function prewarmEnvironmentShaders(
  renderer: THREE.WebGLRenderer,
  keepMs = KEEP_MS,
  schedule: Schedule = afterTwoFrames,
): () => void {
  const generator = new THREE.PMREMGenerator(renderer);
  let target: THREE.WebGLRenderTarget | undefined;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = schedule(() => {
    target = compileWith(renderer, generator);
    timer = setTimeout(dispose, keepMs);
  });
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    cancel();
    if (timer !== undefined) clearTimeout(timer);
    target?.dispose();
    generator.dispose();
  }
  return dispose;
}
