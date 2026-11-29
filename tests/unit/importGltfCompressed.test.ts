/** import_gltf (RV1 RV-M6): quantized + sparse accessors, meshopt / Draco through ctx.meshCodec, node hierarchy as groups, lights and cameras. */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { MeshCodecPort, MeshCodecRequest } from '@core/geometry/meshCodec';
import { createEmptyDocument, type CameraEntity, type LightEntity, type MeshSolidEntity } from '@core/model/types';
import { uint8ArrayToBase64 } from '@lib/base64';
import { GltfBin, TRIANGLE } from '../helpers/gltfBinFixtures';
import type { JsonObject } from '../helpers/gltfFixtures';

const doc0 = createEmptyDocument();
const run = (file: Uint8Array, extra: Record<string, unknown> = {}, ctx?: ExecutionContext): CommandResult =>
  execute(doc0, 'import_gltf', { dataBase64: uint8ArrayToBase64(file), scale: 1, upAxis: 'z', ...extra }, ctx);
const meshes = (result: CommandResult): MeshSolidEntity[] =>
  result.document.order.map((id) => result.document.entities[id] as MeshSolidEntity);
const floatBytes = (values: readonly number[]): Uint8Array => {
  const bytes = new Uint8Array(values.length * 4);
  values.forEach((v, i) => new DataView(bytes.buffer).setFloat32(i * 4, v, true));
  return bytes;
};
const sceneOf = (primitive: JsonObject, extra: JsonObject = {}): JsonObject => ({
  scenes: [{ nodes: [0] }],
  nodes: [{ name: 'n', mesh: 0 }],
  meshes: [{ primitives: [primitive] }],
  ...extra,
});

describe('import_gltf: quantized and sparse accessors', () => {
  it('reads SHORT positions, normalized BYTE normals and normalized USHORT uvs (KHR_mesh_quantization)', () => {
    const bin = new GltfBin();
    const positions = new Uint8Array(24);
    const pv = new DataView(positions.buffer);
    [0, 0, 0, 0, 100, 0, 0, 0, 0, 100, 0, 0].forEach((v, i) => pv.setInt16(i * 2, v, true));
    // elements of 8 bytes: x y z + pad
    const interleaved = new Uint8Array(24);
    const iv = new DataView(interleaved.buffer);
    [
      [0, 0, 0],
      [100, 0, 0],
      [0, 100, 0],
    ].forEach((p, i) => p.forEach((v, c) => iv.setInt16(i * 8 + c * 2, v, true)));
    const position = bin.accessor(bin.view(interleaved, { byteStride: 8 }), 5122, 3, 'VEC3');
    const normals = bin.accessor(bin.view(Uint8Array.from([0, 0, 127, 0, 0, 0, 127, 0, 0, 0, 0, 0]), { byteStride: 4 }), 5120, 3, 'VEC3', {
      normalized: true,
    });
    const uvBytes = new Uint8Array(12);
    [0, 0, 65535, 0, 0, 65535].forEach((v, i) => new DataView(uvBytes.buffer).setUint16(i * 2, v, true));
    const uv = bin.accessor(bin.view(uvBytes), 5123, 3, 'VEC2', { normalized: true });
    const indices = bin.indices([0, 1, 2]);
    const result = run(
      bin.glb({
        ...sceneOf({ attributes: { POSITION: position, NORMAL: normals, TEXCOORD_0: uv }, indices }),
        extensionsRequired: ['KHR_mesh_quantization'],
      }),
    );
    const [entity] = meshes(result);
    expect(entity?.mesh.positions).toEqual([0, 0, 0, 100, 0, 0, 0, 100, 0]);
    expect(entity?.mesh.normals?.slice(0, 3)).toEqual([0, 0, 1]);
    expect(entity?.mesh.uvs).toEqual([0, 1, 1, 1, 0, 0]);
  });

  it('applies sparse substitutions over the base accessor and over a missing bufferView', () => {
    const bin = new GltfBin();
    const sparseIndices = bin.view(Uint8Array.from([1, 0]));
    const sparseValues = bin.view(floatBytes([5, 5, 5]));
    const base = bin.accessor(bin.view(floatBytes(TRIANGLE)), 5126, 3, 'VEC3', {
      sparse: { count: 1, indices: { bufferView: sparseIndices, componentType: 5121 }, values: { bufferView: sparseValues } },
    });
    const indices = bin.indices([0, 1, 2]);
    expect(meshes(run(bin.glb(sceneOf({ attributes: { POSITION: base }, indices }))))[0]?.mesh.positions).toEqual([
      0, 0, 0, 5, 5, 5, 0, 1, 0,
    ]);
    const zero = bin.accessor(0 as never, 5126, 3, 'VEC3', {
      sparse: { count: 1, indices: { bufferView: sparseIndices, componentType: 5121 }, values: { bufferView: sparseValues } },
    });
    delete bin.accessors[zero]!['bufferView'];
    expect(meshes(run(bin.glb(sceneOf({ attributes: { POSITION: zero }, indices }))))[0]?.mesh.positions).toEqual([
      0, 0, 0, 5, 5, 5, 0, 0, 0,
    ]);
  });

  it('refuses a sparse index outside the accessor', () => {
    const bin = new GltfBin();
    const sparseIndices = bin.view(Uint8Array.from([9, 0]));
    const sparseValues = bin.view(floatBytes([5, 5, 5]));
    const base = bin.accessor(bin.view(floatBytes(TRIANGLE)), 5126, 3, 'VEC3', {
      sparse: { count: 1, indices: { bufferView: sparseIndices, componentType: 5121 }, values: { bufferView: sparseValues } },
    });
    const result = run(bin.glb(sceneOf({ attributes: { POSITION: base }, indices: bin.indices([0, 1, 2]) })));
    expect(result.error?.code).toBe('GLTF_BAD_ACCESSOR');
  });
});

describe('import_gltf: compressed geometry through ctx.meshCodec', () => {
  const recorder = (outcome: ReturnType<MeshCodecPort['decode']>): { port: MeshCodecPort; calls: MeshCodecRequest[] } => {
    const calls: MeshCodecRequest[] = [];
    return {
      calls,
      port: {
        decode: (request) => {
          calls.push(request);
          return outcome;
        },
      },
    };
  };
  const withCodec = (port: MeshCodecPort | null): ExecutionContext => ({ ...defaultContext(), meshCodec: port });

  /** Positions in a meshopt-compressed bufferView (the stored bytes are opaque to the fake codec) with a fallback buffer 1. */
  function meshoptFile(): Uint8Array {
    const bin = new GltfBin();
    const compressed = bin.view(Uint8Array.from([1, 2, 3, 4, 5, 6, 7, 8]));
    const view = bin.views.length;
    bin.views.push({
      buffer: 1,
      byteLength: 36,
      extensions: {
        EXT_meshopt_compression: { buffer: 0, byteOffset: 0, byteLength: 8, byteStride: 12, count: 3, mode: 'ATTRIBUTES', filter: 'NONE' },
      },
    });
    void compressed;
    const position = bin.accessor(view, 5126, 3, 'VEC3');
    const indices = bin.indices([0, 1, 2]);
    const json = bin.glb({
      ...sceneOf({ attributes: { POSITION: position }, indices }),
      extensionsRequired: ['EXT_meshopt_compression'],
      buffers: [{ byteLength: bin.bytes().length }, { byteLength: 36, extensions: { EXT_meshopt_compression: { fallback: true } } }],
    });
    return json;
  }

  it('decodes a meshopt bufferView with ONE decode call and reads the accessor from the decoded bytes', () => {
    const { port, calls } = recorder({ ok: true, meshopt: [floatBytes(TRIANGLE)], draco: [] });
    const result = run(meshoptFile(), {}, withCodec(port));
    expect(result.rejected).toBeUndefined();
    expect(calls).toHaveLength(1);
    expect(calls[0]?.meshopt[0]).toMatchObject({ count: 3, byteStride: 12, mode: 'ATTRIBUTES', filter: 'NONE' });
    expect(Array.from(calls[0]?.meshopt[0]?.data ?? [])).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
    expect(meshes(result)[0]?.mesh.positions).toEqual(TRIANGLE);
  });

  it('refuses GLTF_DECODER_MISSING without the port and passes a codec failure code through', () => {
    const missing = run(meshoptFile(), {}, withCodec(null));
    expect(missing.error?.code).toBe('GLTF_DECODER_MISSING');
    expect(missing.error?.remediation).toContain('llull-compute');
    expect(missing.document).toBe(doc0);
    const { port } = recorder({ ok: false, code: 'MESH_CODEC_CORRUPT', message: 'bad stream', index: 0 });
    const failed = run(meshoptFile(), {}, withCodec(port));
    expect(failed.error?.code).toBe('MESH_CODEC_CORRUPT');
    expect(failed.summary).toContain('bad stream');
    expect(failed.error?.remediation).toContain('re-export');
    const { port: short } = recorder({ ok: true, meshopt: [new Uint8Array(3)], draco: [] });
    expect(run(meshoptFile(), {}, withCodec(short)).error?.code).toBe('NATIVE_PROTOCOL');
  });

  it('decodes a Draco primitive (positions, normals, uvs from the stream; no codec call for plain files)', () => {
    const bin = new GltfBin();
    const stream = bin.view(Uint8Array.from([9, 9, 9, 9]));
    const position = bin.accessor(undefined as never, 5126, 3, 'VEC3');
    delete bin.accessors[position]!['bufferView'];
    const file = bin.glb({
      ...sceneOf({
        attributes: { POSITION: position },
        extensions: { KHR_draco_mesh_compression: { bufferView: stream, attributes: { POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 } } },
      }),
      extensionsRequired: ['KHR_draco_mesh_compression'],
    });
    const mesh = {
      indices: Uint32Array.from([0, 1, 2]),
      attributes: {
        POSITION: { components: 3, values: Float32Array.from(TRIANGLE) },
        NORMAL: { components: 3, values: Float32Array.from([0, 0, 1, 0, 0, 1, 0, 0, 1]) },
        TEXCOORD_0: { components: 2, values: Float32Array.from([0, 0, 1, 0, 0, 1]) },
      },
    };
    const { port, calls } = recorder({ ok: true, meshopt: [], draco: [mesh] });
    const result = run(file, {}, withCodec(port));
    expect(calls).toHaveLength(1);
    expect(calls[0]?.draco[0]?.attributes).toEqual({ POSITION: 0, NORMAL: 1, TEXCOORD_0: 2 });
    const [entity] = meshes(result);
    expect(entity?.mesh).toMatchObject({ positions: TRIANGLE, indices: [0, 1, 2], uvs: [0, 1, 1, 1, 0, 0] });
    expect(entity?.mesh.normals).toHaveLength(9);
    const plain = recorder({ ok: true, meshopt: [], draco: [] });
    const bin2 = new GltfBin();
    const p2 = bin2.floats(TRIANGLE, 'VEC3');
    run(bin2.glb(sceneOf({ attributes: { POSITION: p2 }, indices: bin2.indices([0, 1, 2]) })), {}, withCodec(plain.port));
    expect(plain.calls).toHaveLength(0);
  });
});

describe('import_gltf: hierarchy, lights, cameras', () => {
  const tri = (bin: GltfBin): JsonObject => ({ attributes: { POSITION: bin.floats(TRIANGLE, 'VEC3') }, indices: bin.indices([0, 1, 2]) });
  function treeFile(): Uint8Array {
    const bin = new GltfBin();
    return bin.glb({
      scenes: [{ nodes: [0] }],
      nodes: [
        { name: 'root', children: [1, 2, 3] },
        { name: 'sub', children: [4, 5] },
        { name: 'solo', mesh: 0 },
        { children: [6] },
        { name: 'a', mesh: 0 },
        { name: 'b', mesh: 0 },
        { name: 'hidden', mesh: 0 },
      ],
      meshes: [{ primitives: [tri(bin)] }],
    });
  }

  it('hierarchy keep: a group per named node with >= 2 entities below, parent groups hold their descendants', () => {
    const result = run(treeFile());
    const groups = Object.values(result.document.groups);
    const names = result.document.order.map((id) => result.document.entities[id]!.name);
    expect(names).toEqual(['a', 'b', 'solo', 'hidden']);
    expect(groups.map((g) => [g.name, g.memberIds.length])).toEqual([
      ['sub', 2],
      ['root', 4],
    ]);
    expect(groups[0]?.memberIds).toEqual(result.document.order.slice(0, 2));
    expect(result.affected).toEqual([...result.document.order, ...groups.map((g) => g.id)]);
    expect(result.data).toMatchObject({ groups: 2 });
  });

  it('hierarchy flatten: entities only', () => {
    const result = run(treeFile(), { hierarchy: 'flatten' });
    expect(Object.keys(result.document.groups)).toEqual([]);
    expect(result.data).not.toHaveProperty('groups');
  });

  it('imports KHR_lights_punctual lights and perspective cameras as light / camera entities, warns for the rest', () => {
    const bin = new GltfBin();
    const primitive = tri(bin);
    const parts = {
      scenes: [{ nodes: [0, 1, 2, 3, 4, 5, 6] }],
      nodes: [
        { name: 'sun', translation: [0, 5, 0], extensions: { KHR_lights_punctual: { light: 0 } } },
        { name: 'bulb', translation: [1, 2, 3], extensions: { KHR_lights_punctual: { light: 1 } } },
        { name: 'spot', extensions: { KHR_lights_punctual: { light: 2 } } },
        { name: 'cam', translation: [0, 0, 5], camera: 0 },
        { name: 'ortho', camera: 1 },
        { name: 'ghost', extensions: { KHR_lights_punctual: { light: 9 } } },
        { name: 'body', mesh: 0 },
      ],
      meshes: [{ primitives: [primitive] }],
      cameras: [
        { type: 'perspective', perspective: { yfov: 0.5, znear: 0.1, aspectRatio: 2 } },
        { type: 'orthographic', orthographic: { xmag: 1, ymag: 1, znear: 0, zfar: 5 } },
      ],
      extensions: {
        KHR_lights_punctual: {
          lights: [
            { type: 'directional', intensity: 683, color: [1, 1, 1] },
            { type: 'point', intensity: 683 },
            { type: 'spot', intensity: 100, spot: { innerConeAngle: 0.1, outerConeAngle: 0.4 } },
          ],
        },
      },
    };
    const ok = run(bin.glb(parts));
    const entities = ok.document.order.map((id) => ok.document.entities[id]!);
    const lights = entities.filter((e): e is LightEntity => e.kind === 'light');
    const cameras = entities.filter((e): e is CameraEntity => e.kind === 'camera');
    expect(lights.map((l) => [l.name, l.lightType, +l.intensity.toFixed(4)])).toEqual([
      ['sun', 'sun', 1],
      ['bulb', 'point', +(4 * Math.PI).toFixed(4)],
      ['spot', 'spot', +((100 * 4 * Math.PI) / 683).toFixed(4)],
    ]);
    expect(lights[2]).toMatchObject({ coneAngle: 0.8, blend: 0.75 });
    expect(lights[0]?.position).toEqual([0, 5, 0]);
    expect(cameras).toHaveLength(1);
    expect(cameras[0]).toMatchObject({ name: 'cam', sensorWidth: 48, sensorHeight: 24, position: [0, 0, 5] });
    expect(cameras[0]!.focalLength).toBeCloseTo(24 / (2 * Math.tan(0.25)), 6);
    expect(ok.data).toMatchObject({ lights: 3, cameras: 1 });
    expect((ok.data as { warnings: Array<{ code: string }> }).warnings.map((w) => w.code)).toEqual([
      'GLTF_OBJECT_SKIPPED',
      'GLTF_OBJECT_SKIPPED',
    ]);
  });

  it('places lights and cameras through the document frame by default (glTF +Y up metres -> llull Z-up millimetres)', () => {
    const bin = new GltfBin();
    const parts = {
      scenes: [{ nodes: [0, 1, 2] }],
      nodes: [
        { name: 'sun', translation: [0, 5, 0], extensions: { KHR_lights_punctual: { light: 0 } } },
        { name: 'cam', translation: [1, 2, 3], camera: 0 },
        { name: 'body', mesh: 0 },
      ],
      meshes: [{ primitives: [tri(bin)] }],
      cameras: [{ type: 'perspective', perspective: { yfov: 0.5, znear: 0.1, aspectRatio: 2 } }],
      extensions: { KHR_lights_punctual: { lights: [{ type: 'directional', intensity: 683 }] } },
    };
    const framed = execute(doc0, 'import_gltf', { dataBase64: uint8ArrayToBase64(bin.glb(parts)) });
    const entities = framed.document.order.map((id) => framed.document.entities[id]!);
    const sun = entities.find((e): e is LightEntity => e.kind === 'light');
    const cam = entities.find((e): e is CameraEntity => e.kind === 'camera');
    // (x, y, z) m -> (x, -z, y) mm: 5 m up in glTF is 5000 mm up (+Z) in llull
    expect(sun?.position.map((v) => +v.toFixed(6))).toEqual([0, 0, 5000]);
    expect(cam?.position.map((v) => +v.toFixed(6))).toEqual([1000, -3000, 2000]);
  });
});
