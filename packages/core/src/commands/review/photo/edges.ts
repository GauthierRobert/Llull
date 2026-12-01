/**
 * Edge detector of the photo review (a Canny without the Gaussian parameter): 3 x 3 binomial blur, Sobel gradient (grey levels per pixel),
 * non-maximum suppression along the quantised gradient direction, hysteresis with 8-connectivity. Fixed loops, no randomness: the same pixels
 * give the same edges. The one-pixel image border never holds an edge.
 */

import { sample } from '../../../lib/sample';
import { blur3 } from './imageOps';

/** Gradient magnitude (grey levels per pixel, 0-255 scale) at or above which an edge pixel is a seed. */
export const EDGE_HIGH_THRESHOLD = 30;
/** Gradient magnitude an edge pixel needs to be kept when it touches a seed (hysteresis). */
export const EDGE_LOW_THRESHOLD = 12;

function gradient(grey: Float32Array, width: number, height: number): { mag: Float32Array; gx: Float32Array; gy: Float32Array } {
  const [mag, gx, gy] = [new Float32Array(grey.length), new Float32Array(grey.length), new Float32Array(grey.length)];
  const g = (x: number, y: number): number => sample(grey, y * width + x);
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const dx = (g(x + 1, y - 1) + 2 * g(x + 1, y) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2 * g(x - 1, y) - g(x - 1, y + 1)) / 8;
      const dy = (g(x - 1, y + 1) + 2 * g(x, y + 1) + g(x + 1, y + 1) - g(x - 1, y - 1) - 2 * g(x, y - 1) - g(x + 1, y - 1)) / 8;
      const i = y * width + x;
      [gx[i], gy[i], mag[i]] = [dx, dy, Math.hypot(dx, dy)];
    }
  return { mag, gx, gy };
}

/** Index offset of the neighbour pair across which the gradient at a pixel is compared: horizontal, vertical or one of the two diagonals. */
function suppressionOffset(dx: number, dy: number, width: number): number {
  const [ax, ay] = [Math.abs(dx), Math.abs(dy)];
  if (ay <= ax * 0.41421356) return 1;
  if (ax <= ay * 0.41421356) return width;
  return dx * dy > 0 ? width + 1 : width - 1;
}

/** Edge map of a grey image (0-255): 1 on an edge pixel, else 0. @pure */
export function detectEdges(grey: Float32Array, width: number, height: number): Uint8Array {
  const { mag, gx, gy } = gradient(blur3(grey, width, height), width, height);
  const thin = new Uint8Array(grey.length);
  for (let y = 1; y < height - 1; y++)
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x;
      const m = sample(mag, i);
      if (m < EDGE_LOW_THRESHOLD) continue;
      const step = suppressionOffset(sample(gx, i), sample(gy, i), width);
      if (m > sample(mag, i - step) && m >= sample(mag, i + step)) thin[i] = 1;
    }
  const edges = new Uint8Array(grey.length);
  const stack = new Int32Array(grey.length);
  let top = 0;
  for (let i = 0; i < thin.length; i++)
    if (thin[i] === 1 && sample(mag, i) >= EDGE_HIGH_THRESHOLD) {
      edges[i] = 1;
      stack[top++] = i;
    }
  while (top > 0) {
    const i = sample(stack, --top);
    for (const n of [i - width - 1, i - width, i - width + 1, i - 1, i + 1, i + width - 1, i + width, i + width + 1]) {
      if (n < 0 || n >= thin.length || thin[n] !== 1 || edges[n] === 1) continue;
      edges[n] = 1;
      stack[top++] = n;
    }
  }
  return edges;
}
