/**
 * glTF materials as llull appearances (RV1 §5d). Colours stay `#rrggbb` (sRGB), factors are clamped to the appearance ranges. Texture references are
 * placeholders `"<image>|<srgb|linear>"` resolved to document texture ids by `import_gltf` once the images are stored.
 * Channel mapping: glTF packs roughness in G and metalness in B of ONE `metallicRoughnessTexture`, so both channels point at the same (linear)
 * texture with `channel: 'g'` / `'b'`; transmission and clearcoat read R (the default). baseColor / emissive are sRGB, the rest linear.
 * KHR_texture_transform is baked into the primitive UVs (`UvAffine`), because an appearance carries one texture space, not one per map.
 */

import type { Appearance, ColorChannel, ScalarChannel } from '../../model/appearance';
import type { MaterialSpec, MaterialWarning, UvAffine } from './importPlan';
import { appendAll } from '../../lib/appendAll';
import { linearHex } from './colorSpace';
import { type Json, indexOf, listAt, numbersOf, recordAt } from './gltfJson';
import { isRecord } from '../../lib/isRecord';

const unit = (x: unknown, fallback: number): number =>
  typeof x === 'number' && Number.isFinite(x) ? Math.max(0, Math.min(1, x)) : fallback;

/** KHR_texture_transform as an affine, or null for the identity. */
function transformOf(info: Json): UvAffine | null {
  const ext = recordAt(recordAt(info, 'extensions', 'textureInfo') ?? {}, 'KHR_texture_transform', 'textureInfo.extensions');
  if (ext === undefined) return null;
  const [ox, oy] = ext['offset'] === undefined ? [0, 0] : numbersOf(ext['offset'], 2, 'KHR_texture_transform.offset');
  const [sx, sy] = ext['scale'] === undefined ? [1, 1] : numbersOf(ext['scale'], 2, 'KHR_texture_transform.scale');
  const rotation = typeof ext['rotation'] === 'number' && Number.isFinite(ext['rotation']) ? ext['rotation'] : 0;
  const [c, s] = [Math.cos(rotation), Math.sin(rotation)];
  const affine: UvAffine = [c * (sx ?? 1), -s * (sx ?? 1), s * (sy ?? 1), c * (sy ?? 1), ox ?? 0, oy ?? 0];
  return affine.every((v, i) => v === [1, 0, 0, 1, 0, 0][i]) ? null : affine;
}

class MaterialReader {
  uv: UvAffine | null = null;
  readonly warnings: MaterialWarning[] = [];
  private uvSeen = false;

  constructor(
    private readonly textures: readonly unknown[],
    private readonly imageCount: number,
    private readonly where: string,
  ) {}

  warn(code: string, message: string): void {
    this.warnings.push({ code, message: `${this.where}: ${message}` });
  }

  /** The placeholder of the texture `info` (a glTF textureInfo), or undefined when it cannot be used (warned). */
  texture(info: unknown, space: 'srgb' | 'linear', what: string): string | undefined {
    if (!isRecord(info)) return undefined;
    const texture = this.textures[indexOf(info['index'], this.textures.length, `${this.where}.${what}.index`)];
    const ext = isRecord(texture) ? recordAt(texture, 'extensions', 'texture') : undefined;
    const source = isRecord(texture) ? (texture['source'] ?? Object.values(ext ?? {}).find(isRecord)?.['source']) : undefined;
    if (typeof source !== 'number' || source < 0 || source >= this.imageCount) {
      this.warn('GLTF_TEXTURES_SKIPPED', `${what}: the texture has no readable image source (only PNG / JPEG images are read)`);
      return undefined;
    }
    const texCoord = isRecord(info['extensions']) ? recordAt(info['extensions'], 'KHR_texture_transform', 'ext')?.['texCoord'] : undefined;
    if ((texCoord ?? info['texCoord'] ?? 0) !== 0) {
      this.warn('GLTF_TEXTURES_SKIPPED', `${what}: uses TEXCOORD_${String(texCoord ?? info['texCoord'])}, only TEXCOORD_0 is imported`);
      return undefined;
    }
    const transform = transformOf(info);
    if (!this.uvSeen) {
      this.uvSeen = true;
      this.uv = transform;
    } else if (JSON.stringify(transform) !== JSON.stringify(this.uv))
      this.warn(
        'GLTF_TEXTURES_SKIPPED',
        `${what}: its KHR_texture_transform differs from the first texture's; the first one is applied to every map`,
      );
    return `${source}|${space}`;
  }
}

/** The appearance of `material` (a glTF material object). */
export function readMaterial(
  material: Json,
  index: number,
  textures: readonly unknown[],
  imageCount: number,
): MaterialSpec & { warnings: MaterialWarning[] } {
  const reader = new MaterialReader(textures, imageCount, `materials[${index}]`);
  const pbr = recordAt(material, 'pbrMetallicRoughness', 'material') ?? {};
  const ext = recordAt(material, 'extensions', 'material') ?? {};
  const appearance: { -readonly [K in keyof Appearance]: Appearance[K] } = {};

  const factor = pbr['baseColorFactor'] === undefined ? [1, 1, 1, 1] : numbersOf(pbr['baseColorFactor'], 4, 'baseColorFactor');
  const color = linearHex(factor[0] ?? 1, factor[1] ?? 1, factor[2] ?? 1);
  const baseTexture = reader.texture(pbr['baseColorTexture'], 'srgb', 'baseColorTexture');
  const base: { value: string; texture?: string } = { value: color };
  if (baseTexture !== undefined) base.texture = baseTexture;
  appearance.baseColor = base as ColorChannel;

  const mrTexture = reader.texture(pbr['metallicRoughnessTexture'], 'linear', 'metallicRoughnessTexture');
  appearance.metalness = {
    value: unit(pbr['metallicFactor'], 1),
    ...(mrTexture !== undefined ? { texture: mrTexture, channel: 'b' as const } : {}),
  } as ScalarChannel;
  appearance.roughness = {
    value: unit(pbr['roughnessFactor'], 1),
    ...(mrTexture !== undefined ? { texture: mrTexture, channel: 'g' as const } : {}),
  } as ScalarChannel;

  const normal = reader.texture(material['normalTexture'], 'linear', 'normalTexture');
  if (normal !== undefined) {
    const scale = isRecord(material['normalTexture']) ? material['normalTexture']['scale'] : undefined;
    appearance.normal = {
      texture: normal,
      ...(typeof scale === 'number' && Number.isFinite(scale) ? { normalScale: Math.max(0, Math.min(4, scale)) } : {}),
    };
  }

  const emissive = material['emissiveFactor'] === undefined ? [0, 0, 0] : numbersOf(material['emissiveFactor'], 3, 'emissiveFactor');
  if (emissive.some((c) => c > 0)) {
    const texture = reader.texture(material['emissiveTexture'], 'srgb', 'emissiveTexture');
    appearance.emission = {
      value: linearHex(emissive[0] ?? 0, emissive[1] ?? 0, emissive[2] ?? 0),
      ...(texture !== undefined ? { texture } : {}),
    };
    const strength = recordAt(ext, 'KHR_materials_emissive_strength', 'extensions')?.['emissiveStrength'];
    if (typeof strength === 'number' && Number.isFinite(strength) && strength >= 0) appearance.emissionStrength = strength;
  }

  const transmission = recordAt(ext, 'KHR_materials_transmission', 'extensions');
  if (transmission !== undefined) {
    const texture = reader.texture(transmission['transmissionTexture'], 'linear', 'transmissionTexture');
    const value = unit(transmission['transmissionFactor'], 0);
    if (value > 0 || texture !== undefined) appearance.transmission = { value, ...(texture !== undefined ? { texture } : {}) };
  }
  const ior = recordAt(ext, 'KHR_materials_ior', 'extensions')?.['ior'];
  if (typeof ior === 'number' && Number.isFinite(ior)) appearance.ior = Math.max(1, Math.min(3, ior));

  const coat = recordAt(ext, 'KHR_materials_clearcoat', 'extensions');
  if (coat !== undefined) {
    const texture = reader.texture(coat['clearcoatTexture'], 'linear', 'clearcoatTexture');
    const value = unit(coat['clearcoatFactor'], 0);
    if (value > 0 || texture !== undefined) {
      appearance.coat = { value, ...(texture !== undefined ? { texture } : {}) };
      appearance.coatRoughness = unit(coat['clearcoatRoughnessFactor'], 0);
    }
  }
  return { color, appearance, uv: reader.uv, warnings: reader.warnings };
}

/** Spec of every glTF material, deduplicated: `indexOf[i]` is the spec of material i (-1 never). */
export function readMaterials(json: Json): {
  readonly specs: readonly MaterialSpec[];
  readonly specOf: readonly number[];
  readonly warnings: readonly MaterialWarning[];
} {
  const materials = listAt(json, 'materials', 'glTF');
  const textures = listAt(json, 'textures', 'glTF');
  const imageCount = listAt(json, 'images', 'glTF').length;
  const specs: MaterialSpec[] = [];
  const known = new Map<string, number>();
  const warnings: MaterialWarning[] = [];
  const specOf = materials.map((material, i) => {
    if (!isRecord(material)) return -1;
    const { warnings: found, ...spec } = readMaterial(material, i, textures, imageCount);
    appendAll(warnings, found);
    const key = JSON.stringify(spec);
    let at = known.get(key);
    if (at === undefined) {
      at = specs.length;
      specs.push(spec);
      known.set(key, at);
    }
    return at;
  });
  return { specs, specOf, warnings };
}
