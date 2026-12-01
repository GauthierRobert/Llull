/** Pixel helpers of the photo review: area resampling, flattening over white, grey, the 3 x 3 binomial blur. All pure and deterministic. */

import { sample } from '../../../lib/sample';
import type { DecodedImage } from '../../../lib/pngDecode';

/** Area-average resample to `width` (aspect kept, rows rounded); returns the image itself when `width` is not smaller. @pure */
export function resizeToWidth(image: DecodedImage, width: number): DecodedImage {
  if (width >= image.width) return image;
  const height = Math.max(1, Math.round((image.height * width) / image.width));
  const rgba = new Uint8Array(width * height * 4);
  const [sx, sy] = [image.width / width, image.height / height];
  for (let y = 0; y < height; y++) {
    const [y0, y1] = [Math.floor(y * sy), Math.max(Math.floor(y * sy) + 1, Math.ceil((y + 1) * sy))];
    for (let x = 0; x < width; x++) {
      const [x0, x1] = [Math.floor(x * sx), Math.max(Math.floor(x * sx) + 1, Math.ceil((x + 1) * sx))];
      const sum = [0, 0, 0, 0];
      for (let yy = y0; yy < Math.min(y1, image.height); yy++)
        for (let xx = x0; xx < Math.min(x1, image.width); xx++)
          for (let c = 0; c < 4; c++) sum[c] = sample(sum, c) + sample(image.rgba, (yy * image.width + xx) * 4 + c);
      const count = Math.max(1, (Math.min(y1, image.height) - y0) * (Math.min(x1, image.width) - x0));
      for (let c = 0; c < 4; c++) rgba[(y * width + x) * 4 + c] = Math.round(sample(sum, c) / count);
    }
  }
  return { width, height, rgba };
}

/** Interleaved RGB (3 bytes per pixel) of `image` composited over white. @pure */
export function flattenOverWhite(image: DecodedImage): Uint8Array {
  const rgb = new Uint8Array(image.width * image.height * 3);
  for (let i = 0; i < image.width * image.height; i++) {
    const a = sample(image.rgba, i * 4 + 3) / 255;
    for (let c = 0; c < 3; c++) rgb[i * 3 + c] = Math.round(sample(image.rgba, i * 4 + c) * a + 255 * (1 - a));
  }
  return rgb;
}

/** Rec. 601 luma of interleaved RGB, 0-255. @pure */
export function greyOf(rgb: Uint8Array): Float32Array {
  const grey = new Float32Array(rgb.length / 3);
  for (let i = 0; i < grey.length; i++)
    grey[i] = 0.299 * sample(rgb, i * 3) + 0.587 * sample(rgb, i * 3 + 1) + 0.114 * sample(rgb, i * 3 + 2);
  return grey;
}

/** One channel blurred with the separable binomial kernel `[1 2 1] / 4` (border pixels repeat). @pure */
export function blur3(channel: Float32Array, width: number, height: number): Float32Array {
  const pass = (source: Float32Array, horizontal: boolean): Float32Array => {
    const out = new Float32Array(source.length);
    for (let y = 0; y < height; y++)
      for (let x = 0; x < width; x++) {
        const [a, b] = horizontal ? [Math.max(0, x - 1), Math.min(width - 1, x + 1)] : [Math.max(0, y - 1), Math.min(height - 1, y + 1)];
        const [p, q] = horizontal ? [y * width + a, y * width + b] : [a * width + x, b * width + x];
        out[y * width + x] = (sample(source, p) + 2 * sample(source, y * width + x) + sample(source, q)) / 4;
      }
    return out;
  };
  return pass(pass(channel, true), false);
}
