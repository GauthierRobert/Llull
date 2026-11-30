/** The pixels of one plot strip: the primitives rasterised by the same pixel stage as the frame, composited over the background. */

import type { PixelStage } from '../types';
import { appendOverlay, emptyScene, type OverlayPrimitives } from './rasterOverlay';

/** Opaque RGBA of the strip (`width` × `heightPx`). */
export function plotStripPixels(
  primitives: OverlayPrimitives,
  width: number,
  heightPx: number,
  background: readonly [number, number, number],
  pixels: PixelStage,
): Uint8Array {
  const drawn = pixels(appendOverlay(emptyScene(width, heightPx), primitives));
  const out = new Uint8Array(width * heightPx * 4);
  for (let i = 0; i < width * heightPx; i += 1) {
    const alpha = (drawn[i * 4 + 3] ?? 0) / 255;
    for (let c = 0; c < 3; c += 1) out[i * 4 + c] = Math.round((drawn[i * 4 + c] ?? 0) * alpha + (background[c] ?? 0) * (1 - alpha));
    out[i * 4 + 3] = 255;
  }
  return out;
}
