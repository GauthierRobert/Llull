/**
 * Photo foreground of the review: the pixels whose colour is far from the background colour, the median of the image border. Background-coloured
 * regions that touch the border, or that are as large as a through-hole of a part (`HOLE_MIN_SHARE` of the image), are background; smaller
 * enclosed ones (a highlight) stay foreground; foreground specks under `SPECK_MAX_SHARE` of the image are dropped. A cluttered background that
 * differs from the border colour by more than the threshold reads as foreground: pass `maskKey` then.
 */

import { sample } from '../../../lib/sample';
import { blur3 } from './imageOps';
import { labelComponents } from './regions';

/** Euclidean RGB distance (0-255 channels) from the background colour above which a blurred pixel is foreground. */
export const FOREGROUND_COLOR_THRESHOLD = 48;
/** Enclosed background-coloured regions at least this share of the image are holes, not highlights. */
const HOLE_MIN_SHARE = 0.0005;
/** Foreground components below this share of the image are noise. */
const SPECK_MAX_SHARE = 0.0002;

const median = (values: number[]): number => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)] ?? 0;

/** 1 where the photo shows the object, 0 for the background, from interleaved RGB. @pure */
export function photoForeground(rgb: Uint8Array, width: number, height: number): Uint8Array {
  const count = width * height;
  const channels = [0, 1, 2].map((c) =>
    blur3(
      Float32Array.from({ length: count }, (_, i) => sample(rgb, i * 3 + c)),
      width,
      height,
    ),
  );
  const border: number[] = [];
  for (let x = 0; x < width; x++) border.push(x, (height - 1) * width + x);
  for (let y = 1; y < height - 1; y++) border.push(y * width, y * width + width - 1);
  const background = channels.map((channel) => median(border.map((i) => sample(channel, i))));
  const candidate = new Uint8Array(count);
  const limit = FOREGROUND_COLOR_THRESHOLD * FOREGROUND_COLOR_THRESHOLD;
  for (let i = 0; i < count; i++) {
    const d = channels.reduce((sum, channel, c) => sum + (sample(channel, i) - sample(background, c)) ** 2, 0);
    candidate[i] = d <= limit ? 1 : 0;
  }
  const regions = labelComponents(candidate, width, height);
  const foreground = new Uint8Array(count);
  const isBackground = regions.areas.map((area, k) => {
    const box = regions.boxes[k];
    const touches = box !== undefined && (box.x0 === 0 || box.y0 === 0 || box.x1 === width - 1 || box.y1 === height - 1);
    return touches || area >= count * HOLE_MIN_SHARE;
  });
  for (let i = 0; i < count; i++)
    foreground[i] = sample(regions.labels, i) >= 0 && isBackground[sample(regions.labels, i)] === true ? 0 : 1;
  const specks = labelComponents(foreground, width, height);
  const dropped = specks.areas.map((area) => area < count * SPECK_MAX_SHARE);
  for (let i = 0; i < count; i++) if (dropped[sample(specks.labels, i)] === true) foreground[i] = 0;
  return foreground;
}
