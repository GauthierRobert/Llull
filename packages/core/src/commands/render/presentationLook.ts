/**
 * Presentation look of the render_view raster (VIZ1-a, docs/decisions/VIZ1-presentation-and-photo-review.md 2): light neutral parts with one
 * accent colour, fixed studio lighting in camera space (a turntable keeps its look), a vertical grey gradient background. Prepare-stage half
 * (pure TypeScript); the per-pixel half (ambient occlusion, thick dark outlines, contact shadows) is `presentationPixels.ts` and its native
 * twin. Every constant of the look is named here.
 * @pure
 */

import type { CadDocument, Vec3 } from '../../model/types';
import { dot3, normalize3 } from '../../lib/vec3';
import { elementAt } from '../../lib/elementAt';
import { highlight, tint, unit } from './blinnPhong';
import type { SurfaceShading } from './types';
import type { PresentationRequest } from './presentationRequest';

/** Provenance tag of the look's pixels (`data.lookVersion`): bump when the presentation pixels change for the same inputs. */
export const PRESENTATION_LOOK_VERSION = 'presentation/1';
export const DEFAULT_ACCENT_COLOR = '#d9480f';

/** Neutral palette: a face keeps `NEUTRAL_CHROMA` of its chroma (luminance preserved) and its value is clamped to [NEUTRAL_VALUE_MIN, NEUTRAL_VALUE_MAX]. */
const NEUTRAL_CHROMA = 0.15;
const NEUTRAL_VALUE_MIN = 0.55;
const NEUTRAL_VALUE_MAX = 0.85;
const LUMA: Vec3 = [0.2126, 0.7152, 0.0722];

/** Studio lights as camera-space directions toward the light (x right, y up, z toward the viewer) and weights. */
const KEY_CAMERA: Vec3 = [-0.45, 0.55, 0.7];
const FILL_CAMERA: Vec3 = [0.6, 0.1, 0.79];
const RIM_CAMERA: Vec3 = [0, 0.6, -0.8];
const KEY_WEIGHT = 0.75;
const FILL_WEIGHT = 0.25;
const RIM_WEIGHT = 0.3;
/** Hemisphere ambient: `AMBIENT` from above, `AMBIENT_GROUND` times that from below, linear in the camera-space up component of the normal. */
const AMBIENT = 0.3;
const AMBIENT_GROUND = 0.6;

/** Background gradient, top then bottom (used when the request names no `background`). */
export const PRESENTATION_BACKGROUND: readonly [string, string] = ['#f4f5f7', '#c5cad3'];

/** The look parameters of render_view / render_walkthrough / render_motion. */
export interface LookParams {
  readonly look?: 'engineering' | 'presentation' | undefined;
  readonly accentEntityIds?: readonly string[] | undefined;
  readonly accentColor?: string | undefined;
  readonly contactShadow?: boolean | undefined;
}

/** The entity id of an instance part id (`<entity>#<part>`): everything before the first `#`. */
const entityIdOf = (id: string): string => id.replace(/#.*/s, '');

const known = (doc: CadDocument, id: string): boolean => Object.hasOwn(doc.entities, id) || Object.hasOwn(doc.entities, entityIdOf(id));

/** Ids whose entity (or material) carries an explicit appearance. */
function appearanceIds(doc: CadDocument): Set<string> {
  const ids = new Set<string>();
  for (const entity of Object.values(doc.entities)) {
    const material = entity.materialId === undefined ? undefined : doc.materials[entity.materialId];
    if (entity.appearance !== undefined || material?.appearance !== undefined) ids.add(entity.id);
  }
  return ids;
}

/**
 * The presentation request of `params` (null for the engineering look), the summary notes and `ignored`, the notes that report ignored input
 * (frame-composing commands repeat only those). `highlight` is the review highlight set, the default accent when `accentEntityIds` is omitted.
 * @invariant unknown accent ids are ignored and named in the notes; accent parameters with look engineering are ignored and named
 */
export function resolvePresentation(
  doc: CadDocument,
  params: LookParams,
  highlightIds: ReadonlySet<string> | null,
): { readonly request: PresentationRequest | null; readonly notes: string[]; readonly ignored: string } {
  const given = params.accentEntityIds !== undefined || params.accentColor !== undefined || params.contactShadow !== undefined;
  if (params.look !== 'presentation') {
    const notes = given ? ['accentEntityIds / accentColor / contactShadow apply to look "presentation" only; ignored.'] : [];
    return { request: null, notes, ignored: notes.join(' ') };
  }
  const notes: string[] = [];
  const requested = params.accentEntityIds ?? [...(highlightIds ?? [])];
  const accentIds = new Set(requested.filter((id) => known(doc, id)));
  const unknown = requested.filter((id) => !known(doc, id));
  if (unknown.length > 0) notes.push(`Ignored ${unknown.length} unknown accent id(s): ${unknown.slice(0, 5).join(', ')}.`);
  const ignored = notes.join(' ');
  const request: PresentationRequest = {
    accentIds,
    accentColor: params.accentColor ?? DEFAULT_ACCENT_COLOR,
    keepColourIds: appearanceIds(doc),
    contactShadow: params.contactShadow ?? true,
  };
  notes.push(
    `Presentation look (${PRESENTATION_LOOK_VERSION}): neutral parts${accentIds.size > 0 ? `, ${accentIds.size} accent entit${accentIds.size === 1 ? 'y' : 'ies'}` : ''}, studio light, ambient occlusion, dark outlines${request.contactShadow ? ', contact shadows' : ''}; no sun shadows or site sky.`,
  );
  return { request, notes, ignored };
}

/** `rgb` (0..255) as a light neutral: luminance kept, chroma cut to `NEUTRAL_CHROMA`, value clamped to the palette range. */
type Rgb = [number, number, number];

function neutralColour(rgb: Rgb): Rgb {
  const [r, g, b] = [rgb[0] / 255, rgb[1] / 255, rgb[2] / 255];
  const luma = r * LUMA[0] + g * LUMA[1] + b * LUMA[2];
  const grey = (c: number): number => luma + NEUTRAL_CHROMA * (c - luma);
  const [gr, gg, gb] = [grey(r), grey(g), grey(b)];
  const top = Math.max(gr, gg, gb);
  const target = Math.min(NEUTRAL_VALUE_MAX, Math.max(NEUTRAL_VALUE_MIN, top));
  const scaled = (c: number): number => (top > 1e-9 ? (c * target) / top : target) * 255;
  return [scaled(gr), scaled(gg), scaled(gb)];
}

/** Base colour (0..255) of a face of `owner`: the accent colour, its own colour (explicit appearance) or the neutral mapping of it. */
export function presentationBase(look: PresentationRequest, owner: string | undefined, rgb: Rgb, accent: Rgb): Rgb {
  const id = owner ?? '';
  if (look.accentIds.has(id) || look.accentIds.has(entityIdOf(id))) return accent;
  if (look.keepColourIds.has(id)) return rgb;
  return neutralColour(rgb);
}

/** The studio lights as world directions toward each light, fixed to the camera `basis`. */
export interface StudioLights {
  readonly key: Vec3;
  readonly fill: Vec3;
  readonly rim: Vec3;
  readonly up: Vec3;
}

export function studioLights(basis: { fwd: Vec3; right: Vec3; up: Vec3 }): StudioLights {
  const world = (c: Vec3): Vec3 =>
    normalize3([
      basis.right[0] * c[0] + basis.up[0] * c[1] - basis.fwd[0] * c[2],
      basis.right[1] * c[0] + basis.up[1] * c[1] - basis.fwd[1] * c[2],
      basis.right[2] * c[0] + basis.up[2] * c[1] - basis.fwd[2] * c[2],
    ]);
  return { key: world(KEY_CAMERA), fill: world(FILL_CAMERA), rim: world(RIM_CAMERA), up: basis.up };
}

/** Studio-lit colour of `base` (0..255) for a unit `facing` normal; the material class adds the Blinn-Phong highlight of the key light. */
export function studioColour(
  base: readonly number[],
  facing: Vec3,
  toEye: Vec3,
  lights: StudioLights,
  shading: SurfaceShading | undefined,
): number[] {
  const rimDot = Math.max(0, dot3(facing, lights.rim));
  const sky = 0.5 + 0.5 * dot3(facing, lights.up);
  const ambient = AMBIENT * (AMBIENT_GROUND + (1 - AMBIENT_GROUND) * sky);
  const light =
    ambient +
    KEY_WEIGHT * Math.max(0, dot3(facing, lights.key)) +
    FILL_WEIGHT * Math.max(0, dot3(facing, lights.fill)) +
    RIM_WEIGHT * (rimDot * rimDot);
  const colour = base.map((channel) => Math.min(255, channel * light));
  if (shading === undefined) return colour;
  const spec = highlight(facing, toEye, shading, lights.key);
  const metal = unit(shading.metalness);
  return colour.map((channel, k) => Math.min(255, channel + 255 * spec * tint(metal, elementAt(base, k))));
}

/** RGB (`width` x `height` x 3) of the background gradient: top colour at the first row, bottom colour at the last. */
export function gradientBackdrop(width: number, height: number): Uint8Array {
  const channel = (hex: string, c: number): number => parseInt(hex.substring(1 + 2 * c, 3 + 2 * c), 16);
  const [topHex, bottomHex] = PRESENTATION_BACKGROUND;
  const out = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y += 1) {
    const t = height > 1 ? y / (height - 1) : 0;
    for (let c = 0; c < 3; c += 1) {
      const [from, to] = [channel(topHex, c), channel(bottomHex, c)];
      const shade = Math.round(from + (to - from) * t);
      for (let x = 0; x < width; x += 1) out[(y * width + x) * 3 + c] = shade;
    }
  }
  return out;
}
