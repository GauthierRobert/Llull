/**
 * Supersampled z-buffer of the raster per-pixel stage and its outline rule, shared by the engineering resolve (`raster.ts`) and the
 * presentation resolve (`presentationPixels.ts`). The native twin (`scene_cpu.rs`) reproduces `edgeKinds` bit for bit.
 * @pure
 */

import { elementAt } from '../../lib/elementAt';
import type { RasterScene } from '../../model/raster';

export interface Buffers {
  readonly width: number;
  readonly height: number;
  readonly depth: Float32Array;
  /** Index of the face a pixel shows, -1 = empty. */
  readonly face: Int32Array;
}

/** Outline kinds of `edgeKinds` (bit flags): a crease / depth / entity break, and a coverage break (the silhouette). */
export const EDGE_FEATURE = 1;
export const EDGE_SILHOUETTE = 2;

export const value = (array: Float64Array, index: number): number => array[index] ?? 0;

/** Per pixel, the outline kinds of the breaks toward its right and lower neighbours (0 = none); strokes never outline. */
export function edgeKinds(scene: RasterScene, buffers: Buffers): Uint8Array {
  const { width, height, depth, face } = buffers;
  const { faces, creaseCos, depthJump } = scene;
  const linear = scene.projection === 'perspective' ? (z: number): number => -1 / z : (z: number): number => z;
  const edge = new Uint8Array(width * height);
  const isLine = (f: number): boolean => f >= 0 && (value(faces, f * 8 + 7) & 2) !== 0;
  const differs = (a: number, b: number): number => {
    const fa = elementAt(face, a);
    const fb = elementAt(face, b);
    if (isLine(fa) || isLine(fb)) return 0;
    if (fa < 0 || fb < 0) return fa !== fb ? EDGE_SILHOUETTE : 0;
    if (fa === fb) return 0;
    if (value(faces, fa * 8 + 6) !== value(faces, fb * 8 + 6)) return EDGE_FEATURE;
    if (Math.abs(linear(elementAt(depth, a)) - linear(elementAt(depth, b))) > depthJump) return EDGE_FEATURE;
    let cos = 0;
    for (let k = 3; k < 6; k += 1) cos += value(faces, fa * 8 + k) * value(faces, fb * 8 + k);
    return cos < creaseCos ? EDGE_FEATURE : 0;
  };
  for (let y = 0; y < height; y += 1)
    for (let x = 0; x < width; x += 1) {
      const index = y * width + x;
      edge[index] = (x + 1 < width ? differs(index, index + 1) : 0) | (y + 1 < height ? differs(index, index + width) : 0);
    }
  return edge;
}
