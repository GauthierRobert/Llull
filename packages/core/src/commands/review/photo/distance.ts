/** Two-pass distance transform (8-neighbour chamfer, axial step 1, diagonal step √2: at most 8 % above the Euclidean distance). */

import { sample } from '../../../lib/sample';

/**
 * Distance in pixels from every pixel to the nearest non-zero pixel of `set`; `Math.hypot(width, height)` everywhere when `set` is empty.
 * @pure
 */
export function distanceTransform(set: Uint8Array, width: number, height: number): Float32Array {
  const far = Math.hypot(width, height);
  const out = new Float32Array(width * height);
  for (let i = 0; i < out.length; i++) out[i] = set[i] === 0 ? far : 0;
  const diagonal = Math.SQRT2;
  const relax = (x: number, y: number, dx: number, dy: number, step: number): number => {
    const [nx, ny] = [x + dx, y + dy];
    return nx < 0 || ny < 0 || nx >= width || ny >= height ? far : sample(out, ny * width + nx) + step;
  };
  for (let y = 0; y < height; y++)
    for (let x = 0; x < width; x++) {
      const i = y * width + x;
      out[i] = Math.min(
        sample(out, i),
        relax(x, y, -1, 0, 1),
        relax(x, y, -1, -1, diagonal),
        relax(x, y, 0, -1, 1),
        relax(x, y, 1, -1, diagonal),
      );
    }
  for (let y = height - 1; y >= 0; y--)
    for (let x = width - 1; x >= 0; x--) {
      const i = y * width + x;
      out[i] = Math.min(
        sample(out, i),
        relax(x, y, 1, 0, 1),
        relax(x, y, 1, 1, diagonal),
        relax(x, y, 0, 1, 1),
        relax(x, y, -1, 1, diagonal),
      );
    }
  return out;
}
