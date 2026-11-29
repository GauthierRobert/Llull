/**
 * UsdPreviewSurface materials as llull appearances (the reader of `usdMaterialsOut`). Texture references are placeholders `"<package path>|<srgb|linear>"`
 * resolved when the images are stored. Channel semantics follow the glTF reader: base colour / emission sRGB, the rest linear; a roughness / metalness texture
 * channel is the `outputs:` the shader is connected to (g, b ...).
 */

import type { Appearance } from '../../../model/appearance';
import { linearHex } from '../colorSpace';
import type { MaterialSpec, MaterialWarning } from '../importPlan';
import type { Stage, StagePrim } from './usdStage';
import { type ValueReader, assetOf } from './usdValues';

const DEFAULT_COLOR = '#9aa5b1';

/** The prim a connection target `</a/b.outputs:x>` names, and the output `x`. */
function connected(stage: Stage, prim: StagePrim, input: string): { shader: StagePrim; output: string } | null {
  const target = prim.attributes.get(input)?.connect[0];
  if (target === undefined) return null;
  const dot = target.lastIndexOf('.');
  const shader = stage.at(dot < 0 ? target : target.slice(0, dot));
  return shader === null ? null : { shader, output: dot < 0 ? '' : target.slice(dot + 1).replace(/^outputs:/, '') };
}

const clamp01 = (x: number): number => Math.max(0, Math.min(1, x));

class MaterialBuilder {
  readonly appearance: { -readonly [K in keyof Appearance]: Appearance[K] } = {};
  color: string | null = null;

  constructor(
    private readonly stage: Stage,
    private readonly reader: ValueReader,
    private readonly shader: StagePrim,
    private readonly warnings: MaterialWarning[],
  ) {}

  /** A UsdUVTexture feeding `input`: its placeholder, scale (rgba) and the connected output, or null. */
  private texture(input: string, space: 'srgb' | 'linear'): { placeholder: string; scale: number[] | null; output: string } | null {
    const link = connected(this.stage, this.shader, input);
    if (link === null) return null;
    if (this.reader.string(link.shader, 'info:id') !== 'UsdUVTexture') {
      this.warnings.push({
        code: 'USD_TEXTURES_SKIPPED',
        message: `${this.shader.path} ${input} is driven by ${this.reader.string(link.shader, 'info:id') ?? 'a node'}, not a UsdUVTexture`,
      });
      return null;
    }
    const file = assetOf(this.reader.value(link.shader, 'inputs:file'));
    if (file === null) return null;
    const coordinates = connected(this.stage, link.shader, 'inputs:st');
    if (coordinates !== null && this.reader.string(coordinates.shader, 'info:id') !== 'UsdPrimvarReader_float2')
      this.warnings.push({
        code: 'USD_TEXTURES_SKIPPED',
        message: `${link.shader.path}: its texture coordinates come from ${this.reader.string(coordinates.shader, 'info:id') ?? 'a node'}, not a plain UsdPrimvarReader_float2 (the transform is ignored)`,
      });
    return { placeholder: `${file}|${space}`, scale: this.reader.tuple(link.shader, 'inputs:scale', 4) ?? null, output: link.output };
  }

  color3(input: string): { value?: string; texture?: string } | null {
    const texture = this.texture(input, 'srgb');
    const constant = this.reader.tuple(this.shader, input, 3);
    if (texture !== null) {
      const tint = texture.scale;
      return {
        ...(tint !== null && tint.slice(0, 3).some((c) => c !== 1) ? { value: linearHex(tint[0] ?? 1, tint[1] ?? 1, tint[2] ?? 1) } : {}),
        texture: texture.placeholder,
      };
    }
    return constant === undefined ? null : { value: linearHex(constant[0] ?? 0, constant[1] ?? 0, constant[2] ?? 0) };
  }

  scalar(input: string): { value?: number; texture?: string; channel?: 'r' | 'g' | 'b' | 'a' } | null {
    const texture = this.texture(input, 'linear');
    if (texture !== null) {
      const channel = (['r', 'g', 'b', 'a'] as const).find((c) => c === texture.output) ?? 'r';
      const factor = texture.scale?.[['r', 'g', 'b', 'a'].indexOf(channel)];
      return {
        ...(factor !== undefined && factor !== 1 ? { value: clamp01(factor) } : {}),
        texture: texture.placeholder,
        ...(channel !== 'r' ? { channel } : {}),
      };
    }
    const constant = this.reader.number(this.shader, input);
    return constant === undefined ? null : { value: clamp01(constant) };
  }

  /** The emissive channel: the colour divided by its strength (`llull:emissionStrength`, else the largest component above 1), or null when nothing glows. */
  private emission(material: StagePrim): { channel: { value?: string; texture?: string }; strength?: number } | null {
    const textured = this.color3('inputs:emissiveColor');
    const raw = this.reader.tuple(this.shader, 'inputs:emissiveColor', 3);
    const declared = this.reader.number(material, 'llull:emissionStrength');
    if (textured?.texture !== undefined) return { channel: textured, ...(declared !== undefined ? { strength: declared } : {}) };
    if (raw === undefined || raw.every((c) => c <= 0)) return null;
    const strength = declared !== undefined && declared > 0 ? declared : Math.max(1, raw[0] ?? 0, raw[1] ?? 0, raw[2] ?? 0);
    const [r, g, b] = raw.map((c) => c / strength);
    return { channel: { value: linearHex(r ?? 0, g ?? 0, b ?? 0) }, ...(declared !== undefined || strength > 1 ? { strength } : {}) };
  }

  build(material: StagePrim): void {
    const a = this.appearance;
    const base = this.color3('inputs:diffuseColor');
    if (base !== null) {
      a.baseColor = base;
      this.color = base.value ?? (base.texture !== undefined ? '#ffffff' : null);
    }
    const metallic = this.scalar('inputs:metallic');
    if (metallic !== null) a.metalness = metallic;
    const roughness = this.scalar('inputs:roughness');
    if (roughness !== null) a.roughness = roughness;
    const emissive = this.emission(material);
    if (emissive !== null) a.emission = emissive.channel;
    if (emissive?.strength !== undefined) a.emissionStrength = emissive.strength;
    const normal = this.texture('inputs:normal', 'linear');
    if (normal !== null)
      a.normal = {
        texture: normal.placeholder,
        ...(normal.scale !== null ? { normalScale: Math.max(0, Math.min(4, (normal.scale[0] ?? 2) / 2)) } : {}),
      };
    const transmission = this.reader.number(material, 'llull:transmission');
    const opacity = this.reader.number(this.shader, 'inputs:opacity');
    if (transmission !== undefined) a.transmission = { value: clamp01(transmission) };
    else if (opacity !== undefined && opacity < 1) a.transmission = { value: clamp01(1 - opacity) };
    const ior = this.reader.number(this.shader, 'inputs:ior');
    if (ior !== undefined) a.ior = Math.max(1, Math.min(3, ior));
    const coat = this.scalar('inputs:clearcoat');
    if (coat !== null && (coat.texture !== undefined || (coat.value ?? 0) > 0)) {
      a.coat = coat;
      const coatRoughness = this.reader.number(this.shader, 'inputs:clearcoatRoughness');
      if (coatRoughness !== undefined) a.coatRoughness = clamp01(coatRoughness);
    }
  }
}

/** The appearance of the Material prim `material`, or null (warned) when its surface is not a UsdPreviewSurface. */
export function readUsdMaterial(
  stage: Stage,
  reader: ValueReader,
  material: StagePrim,
): { spec: MaterialSpec; warnings: MaterialWarning[] } | null {
  const warnings: MaterialWarning[] = [];
  const link = connected(stage, material, 'outputs:surface');
  const shader = link?.shader ?? material.children.find((child) => reader.string(child, 'info:id') === 'UsdPreviewSurface') ?? null;
  if (shader === null) {
    warnings.push({ code: 'USD_MATERIAL_UNSUPPORTED', message: `${material.path} has no UsdPreviewSurface surface` });
    return { spec: { color: DEFAULT_COLOR, appearance: {}, uv: null }, warnings };
  }
  if (reader.string(shader, 'info:id') !== 'UsdPreviewSurface') {
    warnings.push({
      code: 'USD_MATERIAL_UNSUPPORTED',
      message: `${shader.path} is a ${reader.string(shader, 'info:id') ?? 'unknown'} shader: only UsdPreviewSurface is imported`,
    });
    return { spec: { color: DEFAULT_COLOR, appearance: {}, uv: null }, warnings };
  }
  const builder = new MaterialBuilder(stage, reader, shader, warnings);
  builder.build(material);
  return { spec: { color: builder.color ?? DEFAULT_COLOR, appearance: builder.appearance, uv: null }, warnings };
}
