// Mesh streaming, as games stream detail: a heavy solid (a 330 000-triangle tree crown) is first drawn with its coarse LOD, and its
// full-resolution geometry is built in a worker and swapped in when it arrives, so opening a site with tree arrays does not stall the
// first frame for seconds. Without Worker, or after a worker error, the geometry is built on this thread in a later task.

import * as THREE from 'three';
import type { Entity } from '@core/model/types';
import {
  type FullGeometryAnswer,
  type FullGeometryRequest,
  type StreamedLod,
  buildStreamedGeometry,
  packSolid,
} from './fullGeometryProtocol';

/**
 * The posted (typed-array) form of each mesh, per immutable mesh object: shared by a solid's coarse and full requests, by every array
 * drawing the same component, and across remounts of the 3D view (which see new entity objects holding the same mesh).
 */
const packedMeshes = new WeakMap<object, unknown>();

function packedOf(solid: Entity): Entity {
  if (solid.kind !== 'mesh') return solid;
  let mesh = packedMeshes.get(solid.mesh);
  if (mesh === undefined) packedMeshes.set(solid.mesh, (mesh = (packSolid(solid) as typeof solid).mesh));
  return { ...solid, mesh: mesh as typeof solid.mesh };
}

export interface FullGeometryWorkerLike {
  onmessage: ((event: { readonly data: FullGeometryAnswer }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  postMessage(request: FullGeometryRequest): void;
  terminate(): void;
}

export interface FullGeometryStream {
  /**
   * The geometry of `solid` at `lod` (default `full`), built off the main thread when it can be; a geometry without attributes when it
   * has none. The returned function cancels (drops the answer: the caller unmounted).
   */
  request(solid: Entity, done: (geometry: THREE.BufferGeometry) => void, lod?: StreamedLod): () => void;
}

const buildOnThread = (solid: Entity, lod: StreamedLod): THREE.BufferGeometry =>
  buildStreamedGeometry(solid, lod) ?? new THREE.BufferGeometry();

function geometryOf(answer: FullGeometryAnswer): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const { name, array, itemSize } of answer.attributes) geometry.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  if (answer.index !== null) geometry.setIndex(new THREE.BufferAttribute(answer.index, 1));
  if (answer.sphere !== undefined) {
    const [x, y, z, radius] = answer.sphere;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), radius);
  }
  return geometry;
}

/**
 * Where a worker answer is kept: the mesh object (immutable; a remount sees new entity objects holding it) or the solid itself, plus the
 * level and, for the world-frame levels (`full`, `coarse`: `solidTriangles` applies the placement), every field but the mesh.
 */
function answerSlot(solid: Entity, lod: StreamedLod): { readonly owner: object; readonly key: string } {
  if (solid.kind !== 'mesh') return { owner: solid, key: lod };
  if (lod === 'mesh') return { owner: solid.mesh, key: lod };
  const { mesh: _mesh, ...placement } = solid;
  return { owner: solid.mesh, key: `${lod}|${JSON.stringify(placement)}` };
}

export function createFullGeometryStream(makeWorker: () => FullGeometryWorkerLike | null): FullGeometryStream {
  // Answers kept as games keep streamed assets across a level reload: switching 2D -> 3D asks again for every heavy mesh, and an answer is
  // a few typed arrays. Each request still gets its own geometry over them (its owner disposes it; the arrays stay shared and unchanged).
  const answers = new WeakMap<object, Map<string, FullGeometryAnswer>>();
  const remember = (solid: Entity, lod: StreamedLod, answer: FullGeometryAnswer): void => {
    const { owner, key } = answerSlot(solid, lod);
    let byKey = answers.get(owner);
    if (byKey === undefined) answers.set(owner, (byKey = new Map()));
    byKey.set(key, answer);
  };
  const recalled = (solid: Entity, lod: StreamedLod): FullGeometryAnswer | undefined => {
    const { owner, key } = answerSlot(solid, lod);
    return answers.get(owner)?.get(key);
  };
  let worker: FullGeometryWorkerLike | null | undefined;
  const waiting = new Map<
    number,
    { readonly solid: Entity; readonly lod: StreamedLod; readonly done: (geometry: THREE.BufferGeometry) => void }
  >();
  let nextKey = 1;

  const onThreadLater = (solid: Entity, lod: StreamedLod, done: (geometry: THREE.BufferGeometry) => void): (() => void) => {
    const handle = setTimeout(() => done(buildOnThread(solid, lod)), 0);
    return () => clearTimeout(handle);
  };
  const fail = (): void => {
    worker?.terminate();
    worker = null;
    const pending = [...waiting.values()];
    waiting.clear();
    for (const { solid, lod, done } of pending) onThreadLater(solid, lod, done);
  };
  const workerOrNull = (): FullGeometryWorkerLike | null => {
    if (worker !== undefined) return worker;
    worker = makeWorker();
    if (worker === null) return null;
    worker.onmessage = ({ data }): void => {
      const entry = waiting.get(data.key);
      if (entry === undefined) return; // cancelled
      waiting.delete(data.key);
      remember(entry.solid, entry.lod, data);
      entry.done(geometryOf(data));
    };
    worker.onerror = fail;
    return worker;
  };

  return {
    request(solid, done, lod = 'full') {
      const known = recalled(solid, lod);
      if (known !== undefined) {
        done(geometryOf(known));
        return () => undefined;
      }
      const target = workerOrNull();
      if (target === null) return onThreadLater(solid, lod, done);
      const key = nextKey++;
      waiting.set(key, { solid, lod, done });
      try {
        target.postMessage({ key, solid: packedOf(solid), lod });
      } catch {
        waiting.delete(key);
        return onThreadLater(solid, lod, done);
      }
      return () => {
        waiting.delete(key);
      };
    },
  };
}

function browserWorker(): FullGeometryWorkerLike | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./fullGeometry.worker.ts', import.meta.url), { type: 'module' }) as unknown as FullGeometryWorkerLike;
  } catch {
    return null;
  }
}

export const fullGeometryStream: FullGeometryStream = createFullGeometryStream(browserWorker);
