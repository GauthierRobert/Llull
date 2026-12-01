/**
 * One camera rendered to an opaque PNG (walkthrough frames, BCF snapshots): the same scene, budget and raster as render_view (solids and
 * sketches; no grid, axes or captions), composited over a solid background. The pixel stage is the reference raster unless a host's
 * native raster is passed.
 * @pure (with the reference stage)
 */

import { siteLightOf } from './siteLight';
import type { CadDocument, Vec3 } from '../../model/types';
import { encodePng } from '../../lib/png';
import { boundsCenter } from '../../geometry/bounds';
import { ORIGIN } from '../../lib/vec3';
import type { ViewpointCamera } from '../../model/review';
import { computeSceneSnapshot } from '../inspect/scene';
import { rasterScenePixels } from './raster';
import type { RasterScene } from '../../model/raster';
import type { PixelStage, RenderOptions, SurfaceShading } from './types';
import type { RenderLight } from './camera';
import { renderDocument } from './scene';
import { viewpointView } from './viewSetup';
import { skyBackdrop } from './skyRaster';
import { gradientBackdrop } from './presentationLook';
import type { PresentationRequest } from './presentationRequest';

export const FRAME_BACKGROUND = '#1a1a2e';

/** `#rgb` / `#rrggbb` as [r, g, b], or null. */
export function hexRgb(color: string): [number, number, number] | null {
  const hex = color.trim().replace('#', '');
  const full = hex.length === 3 ? hex.replace(/(.)/g, '$1$1') : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(full)) return null;
  return [0, 2, 4].map((i) => parseInt(full.substring(i, i + 2), 16)) as [number, number, number];
}

/** Centre of the scene bounds (the reach of a perspective camera's overlay scale). */
export function sceneCenter(doc: CadDocument): Vec3 {
  const bounds = computeSceneSnapshot(doc).bounds;
  return bounds ? boundsCenter(bounds) : ORIGIN;
}

/** Optional parts of one frame: material class shading, a hook that adds primitives to the raster scene before the pixel stage, and flat entity colours. */
export interface FrameExtras {
  readonly shading?: ReadonlyMap<string, SurfaceShading> | undefined;
  /** Receives the screen-space scene the pixel stage is about to draw and returns the scene to draw (overlays appended). */
  readonly augment?: (scene: RasterScene) => RasterScene;
  readonly colorOverrides?: Readonly<Record<string, string>>;
  /** Hides or recolours the members of instance arrays like the styled scene does its entities (review style of a viewpoint); absent = members as stored. */
  readonly memberView?: RenderOptions['memberView'];
  /** Static extent the site ground plane is fitted to in every frame (animation: the motion bounds); absent = each frame's own faces. */
  readonly groundBounds?: { readonly min: Vec3; readonly max: Vec3 };
  /** Presentation look of the frames (no sun shadows or site sky); `gradient` draws the grey gradient behind them instead of the flat background. */
  readonly look?: { readonly request: PresentationRequest; readonly gradient: boolean };
}

/** `light` with the ground plane fitted to `groundBounds` when given. */
const frameLight = (light: RenderLight, groundBounds: FrameExtras['groundBounds']): RenderLight =>
  groundBounds === undefined || light.shadows === undefined ? light : { ...light, shadows: { ...light.shadows, groundBounds } };

/** Opaque RGBA (`width` × `height` × 4) of `doc` seen by `camera` over `background` (#rrggbb). */
export function renderCameraRgba(
  doc: CadDocument,
  camera: ViewpointCamera,
  width: number,
  height: number,
  background: readonly [number, number, number],
  center: Vec3,
  pixels: PixelStage = rasterScenePixels,
  extras: FrameExtras = {},
): Uint8Array {
  let drawn: Uint8Array | null = null;
  const capture: PixelStage = (scene) => {
    drawn = pixels(extras.augment === undefined ? scene : extras.augment(scene));
    return new Uint8Array(drawn.length);
  };
  const site = siteLightOf(doc);
  const view = viewpointView(camera, width, height, center);
  const { sky, ...lit } = site === null ? { sky: undefined } : frameLight(site.light, extras.groundBounds);
  renderDocument(doc, 'custom', width, height, {
    view,
    caption: false,
    background: null,
    pixels: capture,
    ...(site === null || extras.look !== undefined ? {} : { light: lit as RenderLight }),
    ...(extras.look === undefined ? {} : { look: extras.look.request }),
    ...(extras.shading === undefined ? {} : { shading: extras.shading }),
    ...(extras.colorOverrides === undefined ? {} : { colorOverrides: extras.colorOverrides }),
    ...(extras.memberView === undefined ? {} : { memberView: extras.memberView }),
  });
  const source: Uint8Array = drawn ?? new Uint8Array(width * height * 4);
  const out = new Uint8Array(width * height * 4);
  const backdrop =
    extras.look !== undefined
      ? extras.look.gradient
        ? gradientBackdrop(width, height)
        : null
      : sky === undefined
        ? null
        : skyBackdrop(sky, view.camera, width, height);
  for (let i = 0; i < width * height; i += 1) {
    const alpha = (source[i * 4 + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c += 1)
      out[i * 4 + c] = Math.round(
        (source[i * 4 + c] ?? 0) * alpha + (backdrop === null ? (background[c] ?? 0) : (backdrop[i * 3 + c] ?? 0)) * (1 - alpha),
      );
    out[i * 4 + 3] = 255;
  }
  return out;
}

/** PNG of `doc` seen by `camera`, `width` × `height`, over `background` (#rrggbb). */
export function renderCameraPng(
  doc: CadDocument,
  camera: ViewpointCamera,
  width: number,
  height: number,
  background: readonly [number, number, number],
  center: Vec3,
  pixels: PixelStage = rasterScenePixels,
  extras: FrameExtras = {},
): Uint8Array {
  const rgba = renderCameraRgba(doc, camera, width, height, background, center, pixels, extras);
  return encodePng(width, height, rgba, true);
}
