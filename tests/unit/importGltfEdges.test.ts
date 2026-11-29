/** import_gltf edge inputs (RV1 RV-M6): defaults of materials, textures, lights and cameras, and the warnings of what cannot be read. */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CameraEntity, type LightEntity, type MeshSolidEntity } from '@core/model/types';
import { sha256Hex } from '@lib/sha256';
import { memoryImageAssets, pngBytes, hdrBytes } from '../helpers/imageHeaderFixtures';
import { dataUri, triangleGltf, type JsonObject } from '../helpers/gltfFixtures';

const ctx = (): ExecutionContext => ({ ...defaultContext(), imageAssets: memoryImageAssets({}, sha256Hex) });
const importJson = (json: JsonObject): CommandResult =>
  execute(createEmptyDocument(), 'import_gltf', { text: JSON.stringify(json) }, ctx());
const mesh = (result: CommandResult): MeshSolidEntity => result.document.entities[result.document.order[0]!] as MeshSolidEntity;
const codes = (result: CommandResult): string[] =>
  ((result.data as { warnings?: Array<{ code: string }> }).warnings ?? []).map((w) => w.code);
const png = (): string => dataUri(pngBytes(8, 8));
const withMaterial = (material: JsonObject, extra: JsonObject = {}): JsonObject =>
  triangleGltf({
    materials: [material],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1, material: 0 }] }],
    images: [{ uri: png() }, { uri: png(), name: 'second' }],
    textures: [{ source: 0 }, { source: 1 }, { extensions: { EXT_texture_webp: { source: 1 } } }, {}],
    ...extra,
  });

describe('import_gltf: material edges', () => {
  it('a material without pbrMetallicRoughness takes the glTF defaults (metallic 1, roughness 1, white)', () => {
    const result = importJson(withMaterial({}));
    expect(mesh(result).appearance).toEqual({ baseColor: { value: '#ffffff' }, metalness: { value: 1 }, roughness: { value: 1 } });
  });

  it('reads emissive and transmission textures, ior, clearcoat textures and an extension source texture', () => {
    const result = importJson(
      withMaterial({
        pbrMetallicRoughness: { baseColorTexture: { index: 2 }, metallicFactor: 3, roughnessFactor: -1 },
        emissiveFactor: [0, 0.5, 0],
        emissiveTexture: { index: 1 },
        normalTexture: { index: 0, scale: 9 },
        extensions: {
          KHR_materials_transmission: { transmissionTexture: { index: 0 } },
          KHR_materials_ior: { ior: 9 },
          KHR_materials_clearcoat: { clearcoatTexture: { index: 1 } },
          KHR_materials_emissive_strength: { emissiveStrength: -1 },
        },
      }),
    );
    const a = mesh(result).appearance!;
    expect(a.metalness).toEqual({ value: 1 });
    expect(a.roughness).toEqual({ value: 0 });
    expect(a.emission?.value).toBe('#00bc00');
    expect(a.emissionStrength).toBeUndefined();
    expect(a.normal?.normalScale).toBe(4);
    expect(a.ior).toBe(3);
    expect(a.transmission).toMatchObject({ value: 0 });
    expect(a.coat).toMatchObject({ value: 0 });
    expect(a.coatRoughness).toBe(0);
    expect(Object.keys(result.document.appearance!.textures)).toHaveLength(3);
    expect(Object.values(result.document.appearance!.textures).map((t) => t.name)).toContain('second');
    expect(Object.values(result.document.appearance!.textures).map((t) => t.name)).toContain('second (linear)');
  });

  it('warns for a texture without an image, TEXCOORD_1, and a second texture transform that differs', () => {
    const result = importJson(
      withMaterial({
        pbrMetallicRoughness: { baseColorTexture: { index: 3 }, metallicRoughnessTexture: { index: 0, texCoord: 1 } },
        normalTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0], texCoord: 2 } } },
        emissiveFactor: [1, 1, 1],
        emissiveTexture: { index: 1, extensions: { KHR_texture_transform: { scale: [2, 2] } } },
      }),
    );
    expect(codes(result)).toEqual(['GLTF_TEXTURES_SKIPPED', 'GLTF_TEXTURES_SKIPPED', 'GLTF_TEXTURES_SKIPPED']);
    const second = importJson(
      withMaterial({
        pbrMetallicRoughness: { baseColorTexture: { index: 0, extensions: { KHR_texture_transform: { offset: [0.5, 0] } } } },
        emissiveFactor: [1, 1, 1],
        emissiveTexture: { index: 1, extensions: { KHR_texture_transform: { scale: [2, 2] } } },
      }),
    );
    expect(codes(second)).toEqual(['GLTF_TEXTURES_SKIPPED']);
    expect((second.data as { warnings: Array<{ message: string }> }).warnings[0]?.message).toContain('differs');
  });

  it('skips images that are external, malformed, HDR, past their view, or not images; other images still import', () => {
    const json = withMaterial(
      {
        pbrMetallicRoughness: { baseColorTexture: { index: 0 }, metallicRoughnessTexture: { index: 1 } },
        normalTexture: { index: 2 },
        emissiveFactor: [1, 1, 1],
        emissiveTexture: { index: 3 },
      },
      {
        images: [{ uri: 'wood.png' }, { uri: 'data:image/png;base64,@@@' }, { bufferView: 0 }, { bufferView: 9 }],
        textures: [{ source: 0 }, { source: 1 }, { source: 2 }, { source: 3 }],
      },
    );
    const result = importJson(json);
    expect(codes(result)).toEqual(Array(4).fill('GLTF_TEXTURES_SKIPPED'));
    const hdr = importJson(
      withMaterial(
        { pbrMetallicRoughness: { baseColorTexture: { index: 0 } } },
        { images: [{ uri: dataUri(hdrBytes(4, 4)) }], textures: [{ source: 0 }] },
      ),
    );
    expect(codes(hdr)).toEqual(['GLTF_TEXTURES_SKIPPED']);
    const none = importJson(
      withMaterial({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }, { images: [{ name: 'x' }], textures: [{ source: 0 }] }),
    );
    expect(codes(none)).toEqual(['GLTF_TEXTURES_SKIPPED']);
  });

  it('refuses an image bufferView past its buffer by skipping the image, a store that throws by skipping too', () => {
    const throwing: ExecutionContext = {
      ...defaultContext(),
      imageAssets: {
        readImage: () => null,
        writeImage: () => {
          throw new Error('disk full');
        },
      },
    };
    const result = execute(
      createEmptyDocument(),
      'import_gltf',
      { text: JSON.stringify(withMaterial({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } })) },
      throwing,
    );
    expect(codes(result)).toEqual(['GLTF_TEXTURES_SKIPPED']);
    expect(result.document.appearance).toBeUndefined();
  });

  it('keeps one name per texture when the document already has one of that name', () => {
    const first = importJson(withMaterial({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } }));
    const again = execute(
      first.document,
      'import_gltf',
      { text: JSON.stringify(withMaterial({ pbrMetallicRoughness: { baseColorTexture: { index: 0 } } })) },
      ctx(),
    );
    expect(Object.values(again.document.appearance!.textures).map((t) => t.name)).toEqual(['gltf image 0', 'gltf image 0 #2']);
  });
});

describe('import_gltf: lights and cameras edges', () => {
  const scene = (nodes: JsonObject[], extensions: JsonObject, cameras?: JsonObject[]): JsonObject =>
    triangleGltf({
      scenes: [{ nodes: nodes.map((_, i) => i + 1).concat([0]) }],
      nodes: [{ name: 'body', mesh: 0 }, ...nodes],
      ...(cameras === undefined ? {} : { cameras }),
      extensions: { KHR_lights_punctual: extensions },
    });

  it('uses light defaults (white, intensity 1, spot cone pi/4) and warns for unknown types and bad references', () => {
    const result = importJson(
      scene(
        [
          { name: 'a', extensions: { KHR_lights_punctual: { light: 0 } } },
          { extensions: { KHR_lights_punctual: { light: 1 } } },
          { extensions: { KHR_lights_punctual: { light: 2 } } },
          { extensions: { KHR_lights_punctual: { light: 'x' } } },
          { camera: 'x' },
          { camera: 0 },
          { camera: 1 },
          { camera: 2 },
          { camera: 3 },
          { matrix: [1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1], camera: 4 },
        ],
        {
          lights: [
            { type: 'spot', name: 'Spotty', intensity: -3, color: [1, 2], spot: { innerConeAngle: 9, outerConeAngle: -1 } },
            { type: 'point' },
            { type: 'rect' },
          ],
        },
        [
          { type: 'perspective', name: 'Cam', perspective: { yfov: 0.7 } },
          { type: 'perspective', perspective: { yfov: 4 } },
          { type: 'perspective' },
          { type: 'orthographic' },
          { type: 'perspective', perspective: { yfov: 1, aspectRatio: -2 } },
        ],
      ),
    );
    const lights = result.document.order.map((id) => result.document.entities[id]!).filter((e): e is LightEntity => e.kind === 'light');
    const cameras = result.document.order.map((id) => result.document.entities[id]!).filter((e): e is CameraEntity => e.kind === 'camera');
    expect(lights.map((l) => [l.name, l.lightType, l.lightColor])).toEqual([
      ['a', 'spot', '#ffffff'],
      [undefined, 'point', '#ffffff'],
    ]);
    expect(lights[0]).toMatchObject({ coneAngle: Math.PI / 2, blend: 0 });
    expect(cameras.map((c) => c.name)).toEqual(['Cam', undefined]);
    expect(cameras[1]!.sensorWidth).toBe(36);
    expect(codes(result).filter((c) => c === 'GLTF_OBJECT_SKIPPED').length).toBe(6);
  });
});
