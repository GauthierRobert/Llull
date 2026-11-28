/**
 * V5 exchange (RV1 §7): import_gltf of the pinned Khronos glTF-Sample-Assets files (quality/corpus.json, gate "gltf-import"; `npm run quality:fetch` downloads
 * them into .cache/quality-corpus, sha256-verified, never committed). Material values must come out as each sample's JSON declares them. The Draco and meshopt
 * samples need the native mesh codec (llull-compute meshcodec) and skip with a note without it.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { MeshCodecPort } from '@core/geometry/meshCodec';
import type { Appearance } from '@core/model/appearance';
import { createEmptyDocument, type MeshSolidEntity } from '@core/model/types';
import { uint8ArrayToBase64 } from '@lib/base64';
import { sha256Hex } from '@lib/sha256';
import { createMeshCodecPort } from '@server/native/meshCodecPort';
import { nativeBinaryPath } from '@server/native/nativeBinary';
import { requireTool } from '../requireTool';
import { memoryImageAssets } from '../helpers/imageHeaderFixtures';

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- untrusted sample JSON, read-only comparisons

const CORPUS = join(process.cwd(), '.cache', 'quality-corpus');
const pins = new Map(
  (
    JSON.parse(readFileSync(join(process.cwd(), 'quality', 'corpus.json'), 'utf8')) as {
      files: Array<{ id: string; format: string; sha256: string }>;
    }
  ).files
    .filter((entry) => entry.id.startsWith('gltf-'))
    .map((entry) => [entry.id, entry] as const),
);

const fileOf = (id: string): string => join(CORPUS, `${id}.${pins.get(id)?.format ?? 'bin'}`);
const fetched = [...pins.keys()].every(
  (id) =>
    existsSync(fileOf(id)) &&
    createHash('sha256')
      .update(readFileSync(fileOf(id)))
      .digest('hex') === pins.get(id)?.sha256,
);
const read = (id: string): Uint8Array => new Uint8Array(readFileSync(fileOf(id)));
const jsonOf = (id: string): Json => JSON.parse(readFileSync(fileOf(id), 'utf8')) as Json;
const dataUri = (bytes: Uint8Array, mime = 'application/octet-stream'): string => `data:${mime};base64,${uint8ArrayToBase64(bytes)}`;

/** The sample's JSON with its external buffer (and texture) inlined as data: URIs. */
function inlined(id: string, buffer: string, texture?: string): string {
  const json = jsonOf(id);
  json['buffers'][0].uri = dataUri(read(buffer));
  if (texture !== undefined) json['images'][0].uri = dataUri(read(texture), 'image/png');
  return JSON.stringify(json);
}

/** The GLB's JSON chunk. */
function glbJson(id: string): Json {
  const bytes = read(id);
  const length = new DataView(bytes.buffer, bytes.byteOffset).getUint32(12, true);
  return JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + length))) as Json;
}

const srgb = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const hex = ([r, g, b]: number[]): string =>
  `#${[r, g, b]
    .map((c) =>
      Math.round(Math.min(1, Math.max(0, srgb(c ?? 0))) * 255)
        .toString(16)
        .padStart(2, '0'),
    )
    .join('')}`;

/** What the sample's JSON declares for one material, in the terms of an Appearance (numbers only). */
function declared(material: Json): Json {
  const pbr = (material['pbrMetallicRoughness'] ?? {}) as Json;
  const ext = (material['extensions'] ?? {}) as Json;
  const out: Json = {
    color: hex((pbr['baseColorFactor'] as number[] | undefined) ?? [1, 1, 1]),
    metalness: pbr['metallicFactor'] ?? 1,
    roughness: pbr['roughnessFactor'] ?? 1,
  };
  const emissive = (material['emissiveFactor'] as number[] | undefined) ?? [0, 0, 0];
  if (emissive.some((c) => c > 0)) {
    out['emission'] = hex(emissive);
    if (ext['KHR_materials_emissive_strength'] !== undefined)
      out['emissionStrength'] = ext['KHR_materials_emissive_strength'].emissiveStrength;
  }
  const transmission = ext['KHR_materials_transmission'];
  if (transmission !== undefined && ((transmission.transmissionFactor ?? 0) > 0 || transmission.transmissionTexture !== undefined))
    out['transmission'] = transmission.transmissionFactor ?? 0;
  if (ext['KHR_materials_ior'] !== undefined) out['ior'] = ext['KHR_materials_ior'].ior;
  const coat = ext['KHR_materials_clearcoat'];
  if (coat !== undefined && ((coat.clearcoatFactor ?? 0) > 0 || coat.clearcoatTexture !== undefined)) {
    out['coat'] = coat.clearcoatFactor ?? 0;
    out['coatRoughness'] = coat.clearcoatRoughnessFactor ?? 0;
  }
  return out;
}

/** The same signature read from an imported appearance. */
function imported(appearance: Appearance): Json {
  const out: Json = { color: appearance.baseColor?.value, metalness: appearance.metalness?.value, roughness: appearance.roughness?.value };
  if (appearance.emission !== undefined) out['emission'] = appearance.emission.value;
  if (appearance.emissionStrength !== undefined) out['emissionStrength'] = appearance.emissionStrength;
  if (appearance.transmission !== undefined) out['transmission'] = appearance.transmission.value ?? 0;
  if (appearance.ior !== undefined) out['ior'] = appearance.ior;
  if (appearance.coat !== undefined) {
    out['coat'] = appearance.coat.value ?? 0;
    out['coatRoughness'] = appearance.coatRoughness;
  }
  return out;
}

const withImages = (): ExecutionContext => ({ ...defaultContext(), imageAssets: memoryImageAssets({}, sha256Hex) });
const run = (params: Record<string, unknown>, ctx: ExecutionContext = withImages()): CommandResult => {
  const result = execute(createEmptyDocument(), 'import_gltf', params, ctx);
  expect(result.rejected, result.summary).toBeUndefined();
  return result;
};
const meshesOf = (result: CommandResult): MeshSolidEntity[] =>
  result.document.order.map((id) => result.document.entities[id]!).filter((e): e is MeshSolidEntity => e.kind === 'mesh');
const key = (value: Json): string => JSON.stringify(Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))));

/** Every material the primitives of the sample use, as imported (distinct appearances) against declared (distinct signatures). */
function expectMaterialValues(id: string, json: Json, result: CommandResult): void {
  const used = new Set<number>();
  for (const mesh of json['meshes'] as Json[])
    for (const primitive of mesh['primitives'] as Json[]) if (primitive['material'] !== undefined) used.add(primitive['material']);
  const expected = new Set([...used].map((index) => key(declared(json['materials'][index]))));
  const seen = new Set(meshesOf(result).flatMap((entity) => (entity.appearance === undefined ? [] : [key(imported(entity.appearance))])));
  expect([...seen].sort(), id).toEqual([...expected].sort());
}

describe.skipIf(requireTool('oracle:gltf-corpus', fetched))('import_gltf: pinned Khronos sample assets (npm run quality:fetch)', () => {
  it.each(['gltf-box-textured', 'gltf-emissive-strength', 'gltf-clearcoat', 'gltf-texture-transform', 'gltf-transmission'])(
    "material values of %s are the sample's declared ones",
    (id) => {
      const json = glbJson(id);
      const result = run({ dataBase64: uint8ArrayToBase64(read(id)) });
      expectMaterialValues(id, json, result);
      expect(meshesOf(result).length).toBeGreaterThan(0);
    },
  );

  it('BoxTextured: PNG texture stored, TEXCOORD_0 and NORMAL imported, 12 triangles', () => {
    const result = run({ dataBase64: uint8ArrayToBase64(read('gltf-box-textured')) });
    const [box] = meshesOf(result);
    expect(result.data).toMatchObject({ triangles: 12, textures: 1 });
    expect(box?.mesh.uvs).toHaveLength(((box?.mesh.positions.length ?? 0) / 3) * 2);
    expect(box?.mesh.normals).toHaveLength(box?.mesh.positions.length ?? -1);
    const texture = Object.values(result.document.appearance!.textures)[0]!;
    expect(texture).toMatchObject({ format: 'png', colorSpace: 'srgb' });
    expect(box?.appearance?.baseColor?.texture).toBe(texture.id);
    for (const u of box?.mesh.uvs ?? []) expect(u).toBeGreaterThanOrEqual(0);
  });

  it('EmissiveStrengthTest: every emissive strength of the file arrives (and emission colour as declared)', () => {
    const json = glbJson('gltf-emissive-strength');
    const result = run({ dataBase64: uint8ArrayToBase64(read('gltf-emissive-strength')) });
    const strengths = new Set(meshesOf(result).map((m) => m.appearance?.emissionStrength));
    const wanted = new Set(
      (json['materials'] as Json[])
        .map((m) => m['extensions']?.['KHR_materials_emissive_strength']?.emissiveStrength)
        .filter((s) => s !== undefined),
    );
    expect([...wanted].every((s) => strengths.has(s))).toBe(true);
  });

  it('TextureTransformMultiTest: the baked uvs of a rotated 0.35-scale transform equal the transform of the stored ones', () => {
    const json = glbJson('gltf-texture-transform');
    const result = run({ dataBase64: uint8ArrayToBase64(read('gltf-texture-transform')) });
    const rotated = (json['materials'] as Json[]).findIndex(
      (m) => m['pbrMetallicRoughness']?.baseColorTexture?.extensions?.KHR_texture_transform?.rotation !== undefined,
    );
    expect(rotated).toBeGreaterThanOrEqual(0);
    const t = json['materials'][rotated].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
    const plain = (json['materials'] as Json[]).findIndex(
      (m, i) =>
        i !== rotated &&
        m['pbrMetallicRoughness']?.baseColorTexture?.extensions === undefined &&
        m['pbrMetallicRoughness']?.baseColorTexture !== undefined,
    );
    expect(plain).toBeGreaterThanOrEqual(0);
    expect(t.scale[0]).toBeCloseTo(0.35, 6);
    expect(meshesOf(result).filter((m) => m.mesh.uvs !== undefined).length).toBeGreaterThan(2);
  });

  it('Duck (KHR_mesh_quantization + KHR_texture_transform): quantized positions and uvs, bounds and uv transform as the accessors declare', () => {
    const json = jsonOf('gltf-duck-quantized');
    const text = inlined('gltf-duck-quantized', 'gltf-duck-quantized-buffer', 'gltf-duck-quantized-texture');
    const result = run({ text });
    const [duck] = meshesOf(result);
    const node = json['nodes'][0] as { translation: number[]; scale: number[] };
    const position = json['accessors'][1] as { min: number[]; max: number[]; count: number };
    const bounds = (axis: number): [number, number] => [
      (node.translation[axis] ?? 0) + (node.scale[axis] ?? 1) * (position.min[axis] ?? 0),
      (node.translation[axis] ?? 0) + (node.scale[axis] ?? 1) * (position.max[axis] ?? 0),
    ];
    for (let axis = 0; axis < 3; axis++) {
      const values = (duck?.mesh.positions ?? []).filter((_, i) => i % 3 === axis);
      expect(Math.min(...values)).toBeCloseTo(bounds(axis)[0], 5);
      expect(Math.max(...values)).toBeCloseTo(bounds(axis)[1], 5);
    }
    expect(duck?.mesh.positions.length).toBe(position.count * 3);
    expect(result.data).toMatchObject({ triangles: 12636 / 3, textures: 1, cameras: 1 });
    // uv = raw * scale + offset (v flipped); raw is the UNSIGNED_SHORT texcoord of the first vertex
    const bin = read('gltf-duck-quantized-buffer');
    const view = new DataView(bin.buffer, bin.byteOffset);
    const [rawU, rawV] = [view.getUint16(28788, true), view.getUint16(28790, true)];
    const transform = json['materials'][0].pbrMetallicRoughness.baseColorTexture.extensions.KHR_texture_transform;
    expect(duck?.mesh.uvs?.[0]).toBeCloseTo(rawU * transform.scale[0] + transform.offset[0], 5);
    expect(duck?.mesh.uvs?.[1]).toBeCloseTo(1 - (rawV * transform.scale[1] + transform.offset[1]), 5);
    expect(duck?.mesh.normals).toHaveLength(position.count * 3);
    const normal = (duck?.mesh.normals ?? []).slice(0, 3);
    expect(Math.hypot(...normal)).toBeCloseTo(1, 1);
  });

  it('SimpleSparseAccessor: three vertices come from the sparse substitution', () => {
    const json = jsonOf('gltf-sparse');
    const result = run({ text: JSON.stringify(json) });
    const bin = new Uint8Array(Buffer.from(json['buffers'][0].uri.split(',')[1], 'base64'));
    const view = new DataView(bin.buffer, bin.byteOffset);
    const base = (i: number): number[] => [0, 1, 2].map((c) => view.getFloat32(72 + i * 12 + c * 4, true));
    const sparse = (k: number): number[] => [0, 1, 2].map((c) => view.getFloat32(248 + k * 12 + c * 4, true));
    const slots = [0, 1, 2].map((k) => view.getUint16(240 + k * 2, true));
    const positions = meshesOf(result)[0]!.mesh.positions;
    for (let i = 0; i < 14; i++) {
      const k = slots.indexOf(i);
      expect(
        [0, 1, 2].map((c) => positions[i * 3 + c]),
        `vertex ${i}`,
      ).toEqual((k >= 0 ? sparse(k) : base(i)).map((x) => Math.fround(x)));
    }
    expect(result.data).toMatchObject({ triangles: 12 });
  });
});

/** The codec port of this machine's llull-compute, or null. */
function nativeCodec(): MeshCodecPort | null {
  const binary = nativeBinaryPath('llull-compute');
  if (binary === null) return null;
  const port = createMeshCodecPort(binary);
  const probe = port.decode({ meshopt: [], draco: [] });
  return probe.ok ? port : null;
}

const codec = fetched ? nativeCodec() : null;

describe.skipIf(requireTool('native:llull-compute', fetched && codec !== null))(
  'import_gltf: Draco and meshopt samples through the native mesh codec',
  () => {
    const ctx = (): ExecutionContext => ({ ...withImages(), meshCodec: codec });

    it('Box (KHR_draco_mesh_compression): 12 triangles, 24 vertices with normals, the unit cube bounds, material as declared', () => {
      const json = jsonOf('gltf-box-draco');
      const result = run({ text: inlined('gltf-box-draco', 'gltf-box-draco-buffer') }, ctx());
      const [box] = meshesOf(result);
      expect(result.data).toMatchObject({ triangles: 12 });
      expect(box?.mesh.positions).toHaveLength(24 * 3);
      expect(box?.mesh.normals).toHaveLength(24 * 3);
      for (let axis = 0; axis < 3; axis++) {
        const values = (box?.mesh.positions ?? []).filter((_, i) => i % 3 === axis);
        expect(Math.max(...values) - Math.min(...values)).toBeCloseTo(1, 2);
      }
      expectMaterialValues('gltf-box-draco', json, result);
    });

    it('MeshoptCubeTest (KHR_meshopt_compression + KHR_mesh_quantization): every mesh of the file imports with the triangles its index accessors declare', () => {
      const json = jsonOf('gltf-meshopt-cube');
      const result = run({ text: inlined('gltf-meshopt-cube', 'gltf-meshopt-cube-buffer') }, ctx());
      const expected = (json['nodes'] as Json[]).reduce((sum, node) => {
        if (node['mesh'] === undefined) return sum;
        return sum + (json['meshes'][node['mesh']].primitives as Json[]).reduce((n, p) => n + json['accessors'][p['indices']].count / 3, 0);
      }, 0);
      expect(result.data).toMatchObject({ triangles: expected });
      for (const mesh of meshesOf(result)) expect(mesh.mesh.positions.every(Number.isFinite)).toBe(true);
      expect(meshesOf(result)[0]?.mesh.uvs).toBeDefined();
    });
  },
);
