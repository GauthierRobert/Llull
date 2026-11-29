/** import_gltf fidelity (RV1 RV-M6): materials, textures, uvs / normals, quantization, hierarchy, lights, cameras. */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { PathTraceScene } from '@core/model/pathTrace';
import { createEmptyDocument, type MeshSolidEntity } from '@core/model/types';
import { sha256Hex } from '@lib/sha256';
import { uint8ArrayToBase64 } from '@lib/base64';
import { expectPure } from '../helpers/expectNoOp';
import { memoryImageAssets, pngBytes } from '../helpers/imageHeaderFixtures';
import { GltfBin, TRIANGLE } from '../helpers/gltfBinFixtures';
import type { JsonObject } from '../helpers/gltfFixtures';

const doc0 = createEmptyDocument();
const withAssets = (): ExecutionContext => ({ ...defaultContext(), imageAssets: memoryImageAssets({}, sha256Hex) });
const noAssets = (): ExecutionContext => ({ ...defaultContext(), imageAssets: null });

/** One-triangle GLB with `primitive` extras, `materials`, and the png image `png` at image 0 when given. */
function triangleFile(
  options: {
    materials?: JsonObject[];
    primitive?: JsonObject;
    images?: boolean;
    json?: JsonObject;
    setup?: (bin: GltfBin) => JsonObject;
  } = {},
): string {
  const bin = new GltfBin();
  const position = bin.floats(TRIANGLE, 'VEC3');
  const indices = bin.indices([0, 1, 2]);
  const extra = options.setup?.(bin) ?? {};
  const images =
    options.images === true
      ? { images: [{ bufferView: bin.view(pngBytes(64, 32)), mimeType: 'image/png' }], textures: [{ source: 0 }, { source: 0 }] }
      : {};
  const file = bin.glb({
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ name: 'tri', mesh: 0 }],
    meshes: [
      {
        primitives: [
          {
            attributes: { POSITION: position, ...((extra['attributes'] as JsonObject | undefined) ?? {}) },
            indices,
            material: options.materials === undefined ? undefined : 0,
            ...options.primitive,
          },
        ],
      },
    ],
    ...(options.materials !== undefined ? { materials: options.materials } : {}),
    ...images,
    ...options.json,
  });
  return uint8ArrayToBase64(file);
}

const mesh = (result: ReturnType<typeof execute>): MeshSolidEntity =>
  result.document.entities[result.document.order[0]!] as MeshSolidEntity;

describe('import_gltf: materials', () => {
  const MATERIAL: JsonObject = {
    pbrMetallicRoughness: {
      baseColorFactor: [1, 0, 0.2159, 1],
      baseColorTexture: { index: 0 },
      metallicFactor: 0.25,
      roughnessFactor: 0.75,
      metallicRoughnessTexture: { index: 1 },
    },
    normalTexture: { index: 0, scale: 2 },
    emissiveFactor: [1, 1, 1],
    emissiveTexture: { index: 0 },
    extensions: {
      KHR_materials_emissive_strength: { emissiveStrength: 5 },
      KHR_materials_transmission: { transmissionFactor: 0.5 },
      KHR_materials_ior: { ior: 1.33 },
      KHR_materials_clearcoat: { clearcoatFactor: 0.8, clearcoatRoughnessFactor: 0.2 },
    },
  };

  it('maps factors, packed roughness (G) / metalness (B), normal, emission, transmission, ior and clearcoat; textures go to the store', () => {
    const result = execute(doc0, 'import_gltf', { dataBase64: triangleFile({ materials: [MATERIAL], images: true }) }, withAssets());
    expect(result.rejected).toBeUndefined();
    const appearance = mesh(result).appearance!;
    const textures = result.document.appearance!.textures;
    const srgb = Object.values(textures).find((t) => t.colorSpace === 'srgb')!;
    const linear = Object.values(textures).find((t) => t.colorSpace === 'linear')!;
    expect(Object.keys(textures)).toHaveLength(2);
    expect(srgb).toMatchObject({ width: 64, height: 32, format: 'png' });
    expect(appearance.baseColor).toEqual({ value: '#ff0080', texture: srgb.id });
    expect(appearance.metalness).toEqual({ value: 0.25, texture: linear.id, channel: 'b' });
    expect(appearance.roughness).toEqual({ value: 0.75, texture: linear.id, channel: 'g' });
    expect(appearance.normal).toEqual({ texture: linear.id, normalScale: 2 });
    expect(appearance.emission).toEqual({ value: '#ffffff', texture: srgb.id });
    expect(appearance).toMatchObject({
      emissionStrength: 5,
      transmission: { value: 0.5 },
      ior: 1.33,
      coat: { value: 0.8 },
      coatRoughness: 0.2,
    });
    expect(mesh(result).color).toBe('#ff0080');
    expect(result.data).toMatchObject({ appearances: 1, textures: 2 });
    expect(result.document.appearance!.textureOrder).toEqual([linear.id, srgb.id]);
  });

  it('render_realistic hands the packed channels to the path tracer: roughness reads G (1), metalness B (2) of one texture', () => {
    const ctx = withAssets();
    const imported = execute(doc0, 'import_gltf', { dataBase64: triangleFile({ materials: [MATERIAL], images: true }) }, ctx);
    expect(imported.rejected).toBeUndefined();
    const scenes: PathTraceScene[] = [];
    const pathTrace = { render: (scene: PathTraceScene) => (scenes.push(scene), { ok: false as const, code: 'X', message: 'x' }) };
    const rendered = execute(imported.document, 'render_realistic', { width: 16, height: 16, samples: 1 }, { ...ctx, pathTrace });
    expect(scenes, rendered.summary).toHaveLength(1);
    const material = scenes[0]?.job.materials.find((m) => m.metalnessTexture !== null);
    expect(material).toMatchObject({ metalnessChannel: 2, roughnessChannel: 1, transmissionChannel: 0, coatChannel: 0 });
    expect(material?.metalnessTexture).toBe(material?.roughnessTexture);
  });

  it('keeps the factors and warns GLTF_TEXTURES_SKIPPED without an image store', () => {
    const result = execute(doc0, 'import_gltf', { dataBase64: triangleFile({ materials: [MATERIAL], images: true }) }, noAssets());
    expect(result.rejected).toBeUndefined();
    const appearance = mesh(result).appearance!;
    expect(appearance.metalness).toEqual({ value: 0.25 });
    expect(appearance.baseColor).toEqual({ value: '#ff0080' });
    expect(appearance.normal).toBeUndefined();
    expect(result.document.appearance).toBeUndefined();
    const warnings = (result.data as { warnings: Array<{ code: string }> }).warnings;
    expect(warnings.map((w) => w.code)).toEqual(['GLTF_TEXTURES_SKIPPED']);
    expect(result.summary).toContain('GLTF_TEXTURES_SKIPPED');
  });

  it('skips an image over the texture side cap with a warning and keeps the rest', () => {
    const file = triangleFile({ materials: [MATERIAL], images: true, setup: () => ({}) });
    const huge = new GltfBin();
    const position = huge.floats(TRIANGLE, 'VEC3');
    const indices = huge.indices([0, 1, 2]);
    const image = huge.view(pngBytes(9000, 10));
    const big = huge.glb({
      scenes: [{ nodes: [0] }],
      nodes: [{ mesh: 0 }],
      meshes: [{ primitives: [{ attributes: { POSITION: position }, indices, material: 0 }] }],
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }],
      images: [{ bufferView: image }],
      textures: [{ source: 0 }],
    });
    void file;
    const result = execute(doc0, 'import_gltf', { dataBase64: uint8ArrayToBase64(big) }, withAssets());
    expect((result.data as { warnings: Array<{ message: string }> }).warnings[0]?.message).toContain('TEXTURE_TOO_LARGE');
    expect(mesh(result).appearance!.baseColor).toEqual({ value: '#ffffff' });
  });

  it('shares one appearance between primitives with identical materials', () => {
    const bin = new GltfBin();
    const position = bin.floats(TRIANGLE, 'VEC3');
    const indices = bin.indices([0, 1, 2]);
    const file = bin.glb({
      scenes: [{ nodes: [0] }],
      nodes: [{ name: 'two', mesh: 0 }],
      meshes: [
        {
          primitives: [
            { attributes: { POSITION: position }, indices, material: 0 },
            { attributes: { POSITION: position }, indices, material: 1 },
          ],
        },
      ],
      materials: [{ pbrMetallicRoughness: { metallicFactor: 0 } }, { pbrMetallicRoughness: { metallicFactor: 0 } }],
    });
    const result = execute(doc0, 'import_gltf', { dataBase64: uint8ArrayToBase64(file) });
    const [a, b] = result.document.order.map((id) => result.document.entities[id]!.appearance);
    expect(a).toBe(b);
    expect(result.data).toMatchObject({ appearances: 1 });
  });

  it('bakes KHR_texture_transform into the uvs and flips v (llull image row 0 is v = 1)', () => {
    const transform = { offset: [0.5, 0], scale: [2, 2], rotation: Math.PI / 2 };
    const file = triangleFile({
      materials: [{ pbrMetallicRoughness: { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: transform } } } }],
      images: true,
      setup: (bin) => ({ attributes: { TEXCOORD_0: bin.floats([0, 0, 1, 0, 0, 1], 'VEC2') } }),
    });
    const uvs = mesh(execute(doc0, 'import_gltf', { dataBase64: file }, withAssets())).mesh.uvs!;
    // (u, v) -> (0.5 + cos*2u + sin*2v, -sin*2u + cos*2v) = (0.5 + 2v, -2u); then v' = 1 - that (u = 1 -> 3)
    expect(uvs.map((x) => Math.round(x * 1e6) / 1e6 + 0)).toEqual([0.5, 1, 0.5, 3, 2.5, 1]);
  });

  it('imports TEXCOORD_0 with v flipped and NORMAL unit vectors through the inverse transpose, mirrored with the winding', () => {
    const file = triangleFile({
      json: { nodes: [{ name: 'tri', mesh: 0, scale: [2, 1, 1] }] },
      setup: (bin) => ({
        attributes: { NORMAL: bin.floats([0, 0, 1, 0, 0, 1, 1, 1, 0], 'VEC3'), TEXCOORD_0: bin.floats([0, 0, 1, 0, 0, 1], 'VEC2') },
      }),
    });
    const imported = execute(doc0, 'import_gltf', { dataBase64: file, scale: 1, upAxis: 'z' });
    expect(imported.summary).toContain('Imported');
    const entity = mesh(imported);
    expect(entity.mesh.uvs).toEqual([0, 1, 1, 1, 0, 0]);
    // scale (2,1,1): inverse transpose scales x by 1/2 then renormalizes (1,1,0) -> (0.5, 1, 0)/|.|
    const n = Math.hypot(0.5, 1);
    expect(entity.mesh.normals!.slice(6).map((x) => +x.toFixed(6))).toEqual([+(0.5 / n).toFixed(6), +(1 / n).toFixed(6), 0]);
    const mirrored = triangleFile({
      json: { nodes: [{ name: 'tri', mesh: 0, scale: [-1, 1, 1] }] },
      setup: (bin) => ({ attributes: { NORMAL: bin.floats([1, 0, 0, 1, 0, 0, 1, 0, 0], 'VEC3') } }),
    });
    const flipped = mesh(execute(doc0, 'import_gltf', { dataBase64: mirrored, scale: 1, upAxis: 'z' }));
    expect(flipped.mesh.normals!.slice(0, 3)).toEqual([-1, 0, 0]);
    expect(flipped.mesh.indices).toEqual([0, 2, 1]);
  });

  it('is pure', () => {
    expectPure(doc0, () =>
      execute(doc0, 'import_gltf', { dataBase64: triangleFile({ materials: [MATERIAL], images: true }) }, withAssets()),
    );
  });
});
