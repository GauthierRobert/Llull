import { afterEach, describe, expect, it, vi } from 'vitest';
import type * as THREE from 'three';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type Entity, type MeshData } from '@core/model/types';
import { buildMeshSolidGeometry } from '@ui/viewport/3d/entities/meshSolidGeometry';
import {
  answerFullGeometry,
  packMesh,
  unpackMesh,
  type FullGeometryAnswer,
  type FullGeometryRequest,
} from '@ui/viewport/3d/meshStream/fullGeometryProtocol';
import { createFullGeometryStream, type FullGeometryWorkerLike } from '@ui/viewport/3d/meshStream/fullGeometryStream';

const sphere = (): MeshData => {
  const result = execute(createEmptyDocument(), 'add_icosphere_mesh', { radius: 2, level: 2, position: [5, 0, 0] });
  return (result.document.entities[result.affected[0] ?? ''] as Extract<Entity, { kind: 'mesh' }>).mesh;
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

const values = (geometry: THREE.BufferGeometry, name: string): number[] => Array.from(geometry.getAttribute(name).array);
const answered = (done: ReturnType<typeof vi.fn>): THREE.BufferGeometry => done.mock.calls[0]?.[0] as THREE.BufferGeometry;

afterEach(() => {
  vi.useRealTimers();
});

describe('full geometry stream', () => {
  it('builds in the worker the very geometry the thread builds: positions, creased normals, bounding sphere', () => {
    const mesh = sphere();
    const local = buildMeshSolidGeometry(mesh);
    local.computeBoundingSphere();
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(mesh, done);
    expect(done).not.toHaveBeenCalled();
    worker.reply();
    const streamed = answered(done);
    expect(values(streamed, 'position')).toEqual(Array.from(Float32Array.from(values(local, 'position'))));
    expect(values(streamed, 'normal')).toEqual(Array.from(Float32Array.from(values(local, 'normal'))));
    expect(streamed.boundingSphere?.radius).toBeCloseTo(local.boundingSphere?.radius ?? -1, 5);
    expect(streamed.userData['storedUvs']).toBeUndefined();
  });

  it('keeps the flag of stored UVs, so they are not box-projected over', () => {
    const mesh: MeshData = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], uvs: [0, 0, 1, 0, 0, 1] };
    const worker = fakeWorker();
    const done = vi.fn();
    createFullGeometryStream(() => worker).request(mesh, done);
    worker.reply();
    expect(answered(done).userData['storedUvs']).toBe(true);
    expect(values(answered(done), 'uv')).toEqual([0, 0, 1, 0, 0, 1]);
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
    expect(answered(without).getAttribute('position').count).toBeGreaterThan(0);
  });

  it('posts a mesh as typed arrays and restores plain arrays in the worker', () => {
    const mesh: MeshData = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2], normals: [0, 0, 1, 0, 0, 1, 0, 0, 1] };
    const packed = packMesh(mesh);
    expect(packed.positions).toBeInstanceOf(Float64Array);
    expect(packed.indices).toBeInstanceOf(Uint32Array);
    expect(unpackMesh(structuredClone(packed))).toEqual(mesh);
  });

  it('answers a mesh it has built before at once, with a geometry of its own', () => {
    const mesh = sphere();
    const worker = fakeWorker();
    const stream = createFullGeometryStream(() => worker);
    const first = vi.fn();
    stream.request(mesh, first);
    worker.reply();
    const again = vi.fn();
    stream.request(mesh, again);
    expect(worker.requests).toHaveLength(0);
    expect(answered(again)).not.toBe(answered(first));
    expect(values(answered(again), 'position')).toEqual(values(answered(first), 'position'));
  });
});
