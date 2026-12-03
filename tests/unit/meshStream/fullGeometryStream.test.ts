import { afterEach, describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity } from '@core/model/types';
import { solidTriangles } from '@core/geometry/solidTriangles';
import { buildMeshSolidGeometry, buildTriangleSoupGeometry } from '@ui/viewport/3d/entities/meshSolidGeometry';
import { buildCoarseGeometry, hasCoarseTier } from '@ui/viewport/3d/componentBatch/componentLodGeometry';
import {
  packSolid,
  unpackSolid,
  answerFullGeometry,
  type FullGeometryAnswer,
  type FullGeometryRequest,
} from '@ui/viewport/3d/meshStream/fullGeometryProtocol';
import { createFullGeometryStream, type FullGeometryWorkerLike } from '@ui/viewport/3d/meshStream/fullGeometryStream';

const sphere = (): Entity => {
  const result = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 2, level: 2, position: [5, 0, 0] });
  return result.document.entities[result.affected[0] ?? ''] as Entity;
};

/** Answers through the real protocol when the test says so (a structured clone stands in for the message boundary). */
function fakeWorker(): FullGeometryWorkerLike & { reply(): void; fail(): void; requests: FullGeometryRequest[] } {
  const requests: FullGeometryRequest[] = [];
  const worker = {
    requests,
    onmessage: null as FullGeometryWorkerLike['onmessage'],
    onerror: null as FullGeometryWorkerLike['onerror'],
    postMessage: (request: FullGeometryRequest) => void requests.push(structuredClone(request)),
    terminate: vi.fn(),
    reply() {
      const request = requests.shift() as FullGeometryRequest;
      worker.onmessage?.({ data: answerFullGeometry(request).answer as FullGeometryAnswer });
    },
    fail: () => worker.onerror?.(new Error('crashed')),
  };
  return worker;
}

const positions = (geometry: THREE.BufferGeometry): number[] => Array.from(geometry.getAttribute('position').array);

afterEach(() => {
  vi.useRealTimers();
});

describe('full geometry stream', () => {
  it('rebuilds in the worker the very geometry the thread builds (positions, creased normals)', () => {
    const solid = sphere();
    const local = buildTriangleSoupGeometry(solidTriangles(solid)) as THREE.BufferGeometry;
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(solid, done);
    expect(done).not.toHaveBeenCalled();
    worker.reply();
    const streamed = done.mock.calls[0]?.[0] as THREE.BufferGeometry;
    expect(positions(streamed)).toEqual(Array.from(Float32Array.from(positions(local))));
    expect(Array.from(streamed.getAttribute('normal').array)).toEqual(Array.from(Float32Array.from(local.getAttribute('normal').array)));
  });

  it('drops a cancelled answer, and builds on the thread without a worker or after a crash', () => {
    vi.useFakeTimers();
    const worker = fakeWorker();
    const stream = createFullGeometryStream(() => worker);
    const cancelled = vi.fn();
    stream.request(sphere(), cancelled)();
    worker.reply();
    expect(cancelled).not.toHaveBeenCalled();

    const recovered = vi.fn();
    stream.request(sphere(), recovered);
    worker.fail();
    expect(worker.terminate).toHaveBeenCalled();
    vi.runAllTimers();
    expect(recovered).toHaveBeenCalledOnce();

    const without = vi.fn();
    createFullGeometryStream(() => null).request(sphere(), without);
    vi.runAllTimers();
    expect((without.mock.calls[0]?.[0] as THREE.BufferGeometry).getAttribute('position').count).toBeGreaterThan(0);
  });

  it('answers an empty geometry for a solid without triangles', () => {
    const empty = { ...sphere(), mesh: { positions: [], indices: [] } } as Entity;
    expect(answerFullGeometry({ key: 1, solid: empty }).answer).toEqual({ key: 1, attributes: [], index: null });
  });

  it('streams the coarse tier on request: the very geometry the thread builds, none for a solid without one', () => {
    const solid = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 2, level: 4, position: [1, 0, 0] });
    const detailed = solid.document.entities[solid.affected[0] ?? ''] as Entity;
    expect(hasCoarseTier(detailed)).toBe(true);
    const local = buildCoarseGeometry(detailed) as THREE.BufferGeometry;
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(detailed, done, 'coarse');
    expect(worker.requests[0]?.lod).toBe('coarse');
    worker.reply();
    expect(positions(done.mock.calls[0]?.[0] as THREE.BufferGeometry)).toEqual(Array.from(Float32Array.from(positions(local))));

    const light = sphere();
    expect(hasCoarseTier(light)).toBe(false);
    expect(answerFullGeometry({ key: 2, solid: light, lod: 'coarse' }).answer).toEqual({ key: 2, attributes: [], index: null });
  });

  it('builds the coarse tier on the thread, later, without a worker', () => {
    vi.useFakeTimers();
    const solid = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 2, level: 4, position: [0, 0, 0] });
    const done = vi.fn();
    createFullGeometryStream(() => null).request(solid.document.entities[solid.affected[0] ?? ''] as Entity, done, 'coarse');
    expect(done).not.toHaveBeenCalled();
    vi.runAllTimers();
    const coarse = done.mock.calls[0]?.[0] as THREE.BufferGeometry;
    expect(coarse.getAttribute('position').count).toBeGreaterThan(0);
  });

  it('posts a mesh solid as typed arrays and restores plain arrays in the worker', () => {
    const solid = sphere();
    const packed = packSolid(solid) as Extract<Entity, { kind: 'mesh' }>;
    expect(packed.mesh.positions).toBeInstanceOf(Float64Array);
    expect(packed.mesh.indices).toBeInstanceOf(Uint32Array);
    expect(unpackSolid(structuredClone(packed))).toEqual(solid);
    const withExtras = {
      ...solid,
      mesh: { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], uvs: [0, 0, 1, 0, 0, 1], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1] },
    } as Entity;
    expect(unpackSolid(packSolid(withExtras))).toEqual(withExtras);
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1], position: [0, 0, 0] });
    const plain = box.document.entities[box.affected[0] ?? ''] as Entity;
    expect(packSolid(plain)).toBe(plain);
    expect(unpackSolid(solid)).toBe(solid);
  });

  it('streams the per-entity mesh geometry (crease normals) and answers none for another kind', () => {
    const solid = sphere();
    const local = buildMeshSolidGeometry((solid as Extract<Entity, { kind: 'mesh' }>).mesh);
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(solid, done, 'mesh');
    worker.reply();
    const streamed = done.mock.calls[0]?.[0] as THREE.BufferGeometry;
    expect(positions(streamed)).toEqual(Array.from(Float32Array.from(positions(local))));
    expect(Array.from(streamed.getAttribute('normal').array)).toEqual(Array.from(Float32Array.from(local.getAttribute('normal').array)));
    const box = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1], position: [0, 0, 0] });
    expect(
      answerFullGeometry({ key: 3, solid: box.document.entities[box.affected[0] ?? ''] as Entity, lod: 'mesh' }).answer.attributes,
    ).toEqual([]);
  });

  it('keeps answers per mesh: a remount (new entity, same mesh) is answered at once, a moved copy is asked again in the world frame', () => {
    const solid = sphere();
    const worker = fakeWorker();
    const stream = createFullGeometryStream(() => worker);
    const first = vi.fn();
    stream.request(solid, first, 'mesh');
    worker.reply();
    const again = vi.fn();
    stream.request({ ...solid } as Entity, again, 'mesh');
    expect(worker.requests).toHaveLength(0);
    const [a, b] = [first.mock.calls[0]?.[0] as THREE.BufferGeometry, again.mock.calls[0]?.[0] as THREE.BufferGeometry];
    expect(b).not.toBe(a);
    expect(positions(b)).toEqual(positions(a));

    const full = vi.fn();
    stream.request(solid, full);
    worker.reply();
    stream.request({ ...solid, position: [9, 0, 0] } as Entity, vi.fn());
    expect(worker.requests).toHaveLength(1);
    stream.request({ ...solid } as Entity, vi.fn());
    expect(worker.requests).toHaveLength(1);
  });

  it('sends the bounding sphere with the answer, equal to the one the thread computes', () => {
    const solid = sphere();
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(solid, done, 'mesh');
    worker.reply();
    const streamed = done.mock.calls[0]?.[0] as THREE.BufferGeometry;
    const local = buildMeshSolidGeometry((solid as Extract<Entity, { kind: 'mesh' }>).mesh);
    local.computeBoundingSphere();
    expect(streamed.boundingSphere?.radius).toBeCloseTo(local.boundingSphere?.radius ?? -1, 5);
    expect(streamed.boundingSphere?.center.distanceTo(local.boundingSphere?.center ?? new THREE.Vector3(1e9, 0, 0))).toBeLessThan(1e-5);
  });
});
