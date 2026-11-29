/**
 * Materials of a USD export: one `UsdPreviewSurface` Material per distinct surface (document material values under the entity's appearance
 * override), image channels as `UsdUVTexture` shaders reading `primvars:st` through a `UsdPrimvarReader_float2`. The channels UsdPreviewSurface has no
 * input for travel as `custom` attributes on the Material (`llull:transmission`, `llull:emissionStrength`) so `import_usd` restores them exactly.
 * Colours are written linear; a texture factor is the UsdUVTexture `inputs:scale` (texture x factor, as glTF).
 */

import type { Appearance, ScalarChannel, TextureRecord } from '../../../model/appearance';
import { resolveAppearance } from '../../../model/appearance';
import type { ImageAssetPort } from '../../../geometry/imageAssets';
import type { CadDocument, Entity } from '../../../model/types';
import { appendAll } from '../../../lib/appendAll';
import { hexToLinear } from '../colorSpace';
import { DEFAULT_METALNESS, DEFAULT_ROUGHNESS } from '../gltfScene';
import { NameScope, primBlock, usdAsset, usdNumber, usdString, usdTuple } from './usdText';

/** A texture file the layer references: `path` inside the package, bytes from the image asset store (null when it cannot be read here). */
export interface TextureFile {
  readonly path: string;
  readonly key: string;
  readonly bytes: Uint8Array | null;
}

interface Surface {
  readonly color: string;
  readonly metalness: number;
  readonly roughness: number;
  readonly appearance: Appearance | undefined;
}

export class UsdMaterials {
  readonly textureFiles = new Map<string, TextureFile>();
  readonly warnings: string[] = [];
  private readonly names = new NameScope();
  private readonly known = new Map<string, string>();
  private readonly blocks: string[][] = [];
  private readonly missing = new Set<string>();

  constructor(
    private readonly doc: CadDocument,
    private readonly assets: ImageAssetPort | null | undefined,
    private readonly root: string,
  ) {}

  get count(): number {
    return this.blocks.length;
  }

  /** The Material prim path an entity's surface binds to, or null when it has neither a document material nor an appearance. */
  bind(
    entity: Pick<Entity, 'color' | 'materialId' | 'appearance'> & Partial<Pick<Entity, 'tags' | 'name'>>,
    inheritedMaterialId?: string,
  ): string | null {
    const materialId = entity.materialId ?? inheritedMaterialId;
    const material =
      materialId === undefined || !Object.hasOwn(this.doc.materials, materialId) ? undefined : this.doc.materials[materialId];
    const appearance = resolveAppearance(entity, material, this.doc.appearance?.rules);
    if (material === undefined && appearance === undefined) return null;
    const surface: Surface = {
      color: material?.color ?? entity.color,
      metalness: material?.metalness ?? DEFAULT_METALNESS,
      roughness: material?.roughness ?? DEFAULT_ROUGHNESS,
      appearance,
    };
    const key = JSON.stringify(surface);
    let path = this.known.get(key);
    if (path === undefined) {
      const name = this.names.take(material?.name ?? 'appearance');
      path = `${this.root}/${name}`;
      this.known.set(key, path);
      this.blocks.push(this.materialBlock(name, path, surface));
    }
    return path;
  }

  /** The `def Material` blocks, in first-use order. */
  lines(): string[] {
    return this.blocks.flat();
  }

  /** The package path of texture `record` (registered once), or null when its bytes are not readable (warned once). */
  private texturePath(record: TextureRecord, packed: boolean): string | null {
    const ext = record.format === 'jpeg' ? 'jpg' : record.format;
    const path = `textures/${record.key}.${ext}`;
    if (this.textureFiles.has(path)) return path;
    const bytes = this.assets?.readImage(record.key) ?? null;
    if (bytes === null && packed) {
      if (!this.missing.has(record.key))
        this.warnings.push(`texture '${record.name}' (${record.key}) is not in the image asset store: its channel keeps the factor only`);
      this.missing.add(record.key);
      return null;
    }
    this.textureFiles.set(path, { path, key: record.key, bytes });
    return path;
  }

  /** Whether usdz packing is in effect (set by the command before the first bind). */
  packed = false;

  private materialBlock(name: string, path: string, surface: Surface): string[] {
    const a = surface.appearance;
    const body: string[] = [];
    const inputs: string[] = [];
    const shaders: string[][] = [];
    const reader = `${path}/st`;
    let readerUsed = false;
    const texture = (channelName: string, id: string | undefined, out: 'rgb' | 'r' | 'g' | 'b' | 'a', extra: string[]): string | null => {
      if (id === undefined) return null;
      const record = this.doc.appearance?.textures[id];
      if (record === undefined || record.format === 'hdr') return null;
      const file = this.texturePath(record, this.packed);
      if (file === null) return null;
      readerUsed = true;
      const shader = `${channelName}Tex`;
      shaders.push(
        primBlock(
          'Shader',
          shader,
          [],
          [
            'uniform token info:id = "UsdUVTexture"',
            `asset inputs:file = ${usdAsset(file)}`,
            `float2 inputs:st.connect = <${reader}.outputs:result>`,
            'token inputs:wrapS = "repeat"',
            'token inputs:wrapT = "repeat"',
            `token inputs:sourceColorSpace = ${usdString(record.colorSpace === 'srgb' ? 'sRGB' : 'raw')}`,
            ...extra,
            out === 'rgb' ? 'float3 outputs:rgb' : `float outputs:${out}`,
          ],
        ),
      );
      return `<${path}/${shader}.outputs:${out}>`;
    };
    const scalar = (input: string, channelName: string, channel: ScalarChannel | undefined, fallback: number | undefined): void => {
      const connect = texture(
        channelName,
        channel?.texture,
        channel?.channel ?? 'r',
        channel?.value === undefined
          ? []
          : [`float4 inputs:scale = ${usdTuple([channel.value, channel.value, channel.value, channel.value])}`],
      );
      if (connect !== null) inputs.push(`float inputs:${input}.connect = ${connect}`);
      else {
        const value = channel?.value ?? fallback;
        if (value !== undefined) inputs.push(`float inputs:${input} = ${usdNumber(value)}`);
      }
    };
    const color = (input: string, channelName: string, hex: string | undefined, id: string | undefined, strength = 1): void => {
      const linear = hexToLinear(hex ?? '#ffffff').map((c) => c * strength);
      const connect = texture(
        channelName,
        id,
        'rgb',
        hex === undefined && strength === 1 ? [] : [`float4 inputs:scale = ${usdTuple([...linear, 1])}`],
      );
      if (connect !== null) inputs.push(`color3f inputs:${input}.connect = ${connect}`);
      else if (hex !== undefined) inputs.push(`color3f inputs:${input} = ${usdTuple(linear)}`);
    };
    color(
      'diffuseColor',
      'baseColor',
      a?.baseColor?.value ?? (a?.baseColor?.texture === undefined ? surface.color : undefined),
      a?.baseColor?.texture,
    );
    scalar('metallic', 'metalness', a?.metalness, a?.metalness?.texture === undefined ? surface.metalness : undefined);
    scalar('roughness', 'roughness', a?.roughness, a?.roughness?.texture === undefined ? surface.roughness : undefined);
    if (a?.emission !== undefined) color('emissiveColor', 'emission', a.emission.value, a.emission.texture, a.emissionStrength ?? 1);
    if (a?.normal !== undefined) {
      const s = a.normal.normalScale ?? 1;
      const connect = texture('normal', a.normal.texture, 'rgb', [
        `float4 inputs:scale = ${usdTuple([2 * s, 2 * s, 2 * s, 1])}`,
        `float4 inputs:bias = ${usdTuple([-s, -s, -s, 0])}`,
      ]);
      if (connect !== null) inputs.push(`normal3f inputs:normal.connect = ${connect}`);
    }
    if (a?.transmission?.value !== undefined) inputs.push(`float inputs:opacity = ${usdNumber(1 - a.transmission.value)}`);
    if (a?.ior !== undefined) inputs.push(`float inputs:ior = ${usdNumber(a.ior)}`);
    if (a?.coat !== undefined) {
      scalar('clearcoat', 'coat', a.coat, undefined);
      inputs.push(`float inputs:clearcoatRoughness = ${usdNumber(a.coatRoughness ?? 0.1)}`);
    }
    body.push(`token outputs:surface.connect = <${path}/PBR.outputs:surface>`);
    if (a?.transmission?.value !== undefined) body.push(`custom float llull:transmission = ${usdNumber(a.transmission.value)}`);
    if (a?.emission !== undefined && a.emissionStrength !== undefined)
      body.push(`custom float llull:emissionStrength = ${usdNumber(a.emissionStrength)}`);
    const surfaceInputs = ['uniform token info:id = "UsdPreviewSurface"', 'int inputs:useSpecularWorkflow = 0'];
    appendAll(surfaceInputs, inputs);
    surfaceInputs.push('token outputs:surface');
    appendAll(body, primBlock('Shader', 'PBR', [], surfaceInputs));
    if (readerUsed)
      appendAll(
        body,
        primBlock(
          'Shader',
          'st',
          [],
          ['uniform token info:id = "UsdPrimvarReader_float2"', 'string inputs:varname = "st"', 'float2 outputs:result'],
        ),
      );
    for (const shader of shaders) appendAll(body, shader);
    return primBlock('Material', name, [], body);
  }
}
