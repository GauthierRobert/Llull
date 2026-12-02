/**
 * Blinn-Phong highlight of a material class (plant 09 VIS 5.6) shared by the engineering lighting (`rasterScene.ts`) and the presentation
 * lighting (`presentationLook.ts`). Square root and basic arithmetic only: the number is identical on every platform.
 * @pure
 */

import type { Vec3 } from '../../model/types';
import type { SurfaceShading } from './types';

const SPECULAR_BASE = 0.04;
const SPECULAR_METAL = 0.5;
const SHININESS_MAX = 256;
export const unit = (x: number): number => (x > 0 ? Math.min(1, x) : 0);

/** `base` to the integer power `exponent` (square and multiply: a fixed operation order, so the result is bit-stable). */
function powInt(base: number, exponent: number): number {
  let result = 1;
  let square = base;
  for (let e = exponent; e > 0; e = Math.floor(e / 2)) {
    if (e % 2 === 1) result *= square;
    square *= square;
  }
  return result;
}

/** Highlight tint of one channel: white for a dielectric (metalness 0), the albedo for a metal (metalness 1). */
export const tint = (metalness: number, albedo: number): number => 1 - metalness + (metalness * albedo) / 255;

/**
 * Blinn-Phong highlight of a face for a material class (spec 5.6): k_s (n.h)^s with k_s = 0.04 + 0.5 * metalness and
 * s = round(2 / roughness^2 - 2) clamped to [1, 256]. Square root and basic arithmetic only, so the number is identical on every platform.
 */
export function highlight(facing: Vec3, toEye: Vec3, shading: SurfaceShading, toLight: Vec3): number {
  const hx = toLight[0] + toEye[0];
  const hy = toLight[1] + toEye[1];
  const hz = toLight[2] + toEye[2];
  const length = Math.sqrt(hx * hx + hy * hy + hz * hz);
  if (!(length > 1e-12)) return 0;
  const nh = Math.max(0, (facing[0] * hx + facing[1] * hy + facing[2] * hz) / length);
  const roughness = unit(shading.roughness);
  const shininess = Math.min(SHININESS_MAX, Math.max(1, Math.round(2 / (roughness * roughness) - 2)));
  return (SPECULAR_BASE + SPECULAR_METAL * unit(shading.metalness)) * powInt(nh, shininess);
}
