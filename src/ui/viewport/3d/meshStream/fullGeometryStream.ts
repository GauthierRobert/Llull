// Mesh streaming, as games stream detail: a heavy mesh solid (a 330 000-triangle tree crown) is first drawn as its bounding box, and its
// render geometry is built in a worker and swapped in when it arrives, so opening a site does not stall the first frame for seconds.
// Without Worker, or after a worker error, the geometry is built on this thread in a later task.

import * as THREE from 'three';
import type { MeshData } from '@core/model/types';
import { buildMeshSolidGeometry } from '../entities/meshSolidGeometry';
import { type FullGeometryAnswer, type FullGeometryRequest, packMesh } from './fullGeometryProtocol';

export interface FullGeometryWorkerLike {
  onmessage: ((event: { readonly data: FullGeometryAnswer }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  postMessage(request: FullGeometryRequest): void;
  terminate(): void;
}

export interface FullGeometryStream {
  /** The render geometry of `mesh`, built off the main thread when it can be. The returned function cancels (drops the answer). */
  request(mesh: MeshData, done: (geometry: THREE.BufferGeometry) => void): () => void;
}

function geometryOf(answer: FullGeometryAnswer): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  for (const { name, array, itemSize } of answer.attributes) geometry.setAttribute(name, new THREE.BufferAttribute(array, itemSize));
  if (answer.index !== null) geometry.setIndex(new THREE.BufferAttribute(answer.index, 1));
  if (answer.storedUvs) geometry.userData['storedUvs'] = true;
  if (answer.sphere !== undefined) {
    const [x, y, z, radius] = answer.sphere;
    geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(x, y, z), radius);
  }
  return geometry;
}

export function createFullGeometryStream(makeWorker: () => FullGeometryWorkerLike | null): FullGeometryStream {
  // Answers kept per mesh object (immutable): a remount asks again for every heavy mesh, and an answer is a few typed arrays. Each request
  // still gets its own geometry over them (its owner disposes it; the arrays stay shared and unchanged).
  const answers = new WeakMap<MeshData, FullGeometryAnswer>();
  let worker: FullGeometryWorkerLike | null | undefined;
  const waiting = new Map<number, { readonly mesh: MeshData; readonly done: (geometry: THREE.BufferGeometry) => void }>();
  let nextKey = 1;

  const onThreadLater = (mesh: MeshData, done: (geometry: THREE.BufferGeometry) => void): (() => void) => {
    const handle = setTimeout(() => done(buildMeshSolidGeometry(mesh)), 0);
    return () => clearTimeout(handle);
  };
  const fail = (): void => {
    worker?.terminate();
    worker = null;
    const pending = [...waiting.values()];
    waiting.clear();
    for (const { mesh, done } of pending) onThreadLater(mesh, done);
  };
  const workerOrNull = (): FullGeometryWorkerLike | null => {
    if (worker !== undefined) return worker;
    worker = makeWorker();
    if (worker === null) return null;
    worker.onmessage = ({ data }): void => {
      const entry = waiting.get(data.key);
      if (entry === undefined) return; // cancelled
      waiting.delete(data.key);
      answers.set(entry.mesh, data);
      entry.done(geometryOf(data));
    };
    worker.onerror = fail;
    return worker;
  };

  return {
    request(mesh, done) {
      const known = answers.get(mesh);
      if (known !== undefined) {
        done(geometryOf(known));
        return () => undefined;
      }
      const target = workerOrNull();
      if (target === null) return onThreadLater(mesh, done);
      const key = nextKey++;
      waiting.set(key, { mesh, done });
      try {
        target.postMessage({ key, mesh: packMesh(mesh) });
      } catch {
        waiting.delete(key);
        return onThreadLater(mesh, done);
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
