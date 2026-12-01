/** Raster-mode settings of a render derived from its options: background, per-pixel stage settings, sun (VIZ1-a: the presentation look has none). */

import type { Polygon3D, RenderOptions } from './types';
import type { RasterSettings } from './svg';
import { DEFAULT_BACKGROUND } from './svg';
import { PRESENTATION_BACKGROUND } from './presentationLook';
import { withSunPlan } from './sunShadows';

/** The CSS background of the picture (the top of the gradient stands for it in the presentation look). */
export function backgroundOf(options: RenderOptions): string | null {
  if (options.background !== undefined) return options.background;
  return options.look !== undefined && options.mode !== 'vector' ? PRESENTATION_BACKGROUND[0] : DEFAULT_BACKGROUND;
}

/** Settings of the raster layer (null in vector mode); the presentation look adds its request and the gradient background. */
export function rasterSettingsOf(options: RenderOptions, raster: boolean, radius: number): RasterSettings | null {
  if (!raster) return null;
  const { look } = options;
  return {
    radius,
    ...(options.pixels !== undefined ? { pixels: options.pixels } : {}),
    ...(look === undefined ? {} : { look, gradient: options.background === undefined }),
  };
}

/** The light the picture is drawn with and the shadow report: the presentation look uses studio light only, no sun, shadows or sky. */
export function sunOf(options: RenderOptions, raster: boolean, polygons: readonly Polygon3D[]): ReturnType<typeof withSunPlan> {
  if (options.look !== undefined && raster) return { light: undefined, report: undefined };
  return raster ? withSunPlan(options.light, polygons) : { light: options.light, report: undefined };
}
