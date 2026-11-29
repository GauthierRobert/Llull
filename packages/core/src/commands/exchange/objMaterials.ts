/**
 * Materials of an OBJ export: one MTL material per distinct surface (diffuse colour, optional base-colour texture). The diffuse colour is the entity's
 * appearance base colour, else its document material colour, else the entity colour. A base-colour texture is written as a file beside the OBJ
 * (`map_Kd`) with box-projected `vt` records (the viewport's projection, in the entity frame, one tile per `appearance.uvScale` document units, default 100).
 * @invariant a plain entity keeps the material name `m_<rrggbb>`; a textured one is `m_<rrggbb>_<texture key prefix>`
 * @invariant a texture whose bytes this host cannot read (no image asset store, evicted) or that is HDR is not written: the surface keeps its colour and a warning says so
 */

import type { Appearance, TextureRecord } from '../../model/appearance';
import { resolveAppearance } from '../../model/appearance';
import type { ImageAssetPort } from '../../geometry/imageAssets';
import type { ExportPart } from '../../geometry/entityTriangles';
import type { CadDocument, Vec3 } from '../../model/types';
import { inverseEulerXYZ } from '../../lib/eulerRotation';
import { ORIGIN, sub3 } from '../../lib/vec3';
import { parseHexRgb } from '../../lib/isHexColor';
import { uint8ArrayToBase64 } from '../../lib/base64';

const FALLBACK_COLOR = '#9aa5b1';
const DEFAULT_UV_SCALE = 100;

export interface ObjTextureFile {
  readonly fileName: string;
  readonly base64: string;
}

export interface ObjSurface {
  readonly name: string;
  /** Lowercase `#rrggbb`. */
  readonly color: string;
  /** File name of the base-colour texture, beside the OBJ. */
  readonly textureFile?: string;
  readonly uvScale: number;
}

export interface ObjMaterials {
  readonly surfaceOf: (part: ExportPart) => ObjSurface;
  /** World point -> the part's entity frame (texture coordinates follow the body, as in the viewport). */
  readonly localFrame: (part: ExportPart) => (point: Vec3) => Vec3;
  readonly mtl: string;
  readonly textureFiles: readonly ObjTextureFile[];
  readonly warnings: readonly string[];
}

/** Lowercase `#rrggbb` of a colour (grey when malformed). */
function normalColor(color: string): string {
  const rgb = parseHexRgb(color);
  return rgb === null ? FALLBACK_COLOR : `#${rgb.map((c) => c.toString(16).padStart(2, '0')).join('')}`;
}

function textureOf(doc: CadDocument, appearance: Appearance | undefined): TextureRecord | undefined {
  const id = appearance?.baseColor?.texture;
  const record = id === undefined || doc.appearance === undefined ? undefined : doc.appearance.textures[id];
  return record === undefined || record.format === 'hdr' ? undefined : record;
}

/** The surfaces of `parts` (looked up in `doc`, which holds instance-array members as instances) and the MTL text / texture files they need. */
export function buildObjMaterials(
  doc: CadDocument,
  parts: readonly ExportPart[],
  mtlName: string,
  assets: ImageAssetPort | null | undefined,
): ObjMaterials {
  const surfaces = new Map<string, ObjSurface>();
  const byPart = new Map<ExportPart, ObjSurface>();
  const files = new Map<string, ObjTextureFile>();
  const warnings: string[] = [];
  const missing = new Set<string>();
  for (const part of parts) {
    if (part.tris.length === 0) continue;
    const entity = Object.hasOwn(doc.entities, part.id) ? doc.entities[part.id] : undefined;
    const material =
      entity?.materialId === undefined || !Object.hasOwn(doc.materials, entity.materialId) ? undefined : doc.materials[entity.materialId];
    const appearance = entity === undefined ? undefined : resolveAppearance(entity, material);
    const color = normalColor(appearance?.baseColor?.value ?? material?.color ?? part.color);
    let record = textureOf(doc, appearance);
    const bytes = record === undefined ? null : (assets?.readImage(record.key) ?? null);
    if (record !== undefined && bytes === null) {
      if (!missing.has(record.key))
        warnings.push(
          `texture '${record.name}' (${record.key}) is not in the image asset store: its surface keeps the diffuse colour only`,
        );
      missing.add(record.key);
      record = undefined;
    }
    const base = `m_${color.slice(1)}`;
    const name = record === undefined ? base : `${base}_${record.key.slice(0, 8)}`;
    const textureFile =
      record === undefined ? undefined : `${mtlName}_${record.key.slice(0, 12)}.${record.format === 'jpeg' ? 'jpg' : record.format}`;
    if (record !== undefined && bytes !== null && textureFile !== undefined)
      files.set(textureFile, { fileName: textureFile, base64: uint8ArrayToBase64(bytes) });
    const surface: ObjSurface = {
      name,
      color,
      ...(textureFile === undefined ? {} : { textureFile }),
      uvScale: appearance?.uvScale ?? DEFAULT_UV_SCALE,
    };
    if (!surfaces.has(name)) surfaces.set(name, surface);
    byPart.set(part, surfaces.get(name) as ObjSurface);
  }
  const lines = ['# llull MTL export'];
  for (const surface of surfaces.values()) {
    const [r, g, b] = (parseHexRgb(surface.color) ?? [154, 165, 177]).map((c) => Number((c / 255).toFixed(4)));
    lines.push(`newmtl ${surface.name}`, 'Ka 0 0 0', `Kd ${r} ${g} ${b}`);
    if (surface.textureFile !== undefined) lines.push(`map_Kd ${surface.textureFile}`);
    lines.push('Ks 0.04 0.04 0.04', 'Ns 30', 'd 1', 'illum 2', '');
  }
  return {
    surfaceOf: (part) => byPart.get(part) as ObjSurface,
    localFrame: (part) => {
      const entity = Object.hasOwn(doc.entities, part.id) ? doc.entities[part.id] : undefined;
      const { position, rotation } = entity ?? { position: ORIGIN, rotation: ORIGIN };
      return (point) => inverseEulerXYZ(sub3(point, position), rotation);
    },
    mtl: lines.join('\n'),
    textureFiles: [...files.values()],
    warnings,
  };
}
