/** sRGB `#rrggbb` <-> linear Rec.709 components, full precision (the exchange formats store colours linear). */

import { parseHexRgb } from '../../lib/isHexColor';
import { pow } from '../../lib/pow';

const toLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4));
const toSrgb = (c: number): number => (c <= 0.0031308 ? 12.92 * c : 1.055 * pow(c, 1 / 2.4) - 0.055);
const hex2 = (c: number): string =>
  Math.round(Math.max(0, Math.min(1, toSrgb(Math.max(0, c)))) * 255)
    .toString(16)
    .padStart(2, '0');

/** `#rrggbb` of a linear colour (components clamped to [0, 1]). */
export const linearHex = (r: number, g: number, b: number): string => `#${hex2(r)}${hex2(g)}${hex2(b)}`;

/** Linear components of `#rrggbb`; malformed input -> mid grey. */
export function hexToLinear(hex: string): [number, number, number] {
  const rgb = parseHexRgb(hex);
  if (rgb === null) return [0.214, 0.214, 0.214];
  return [toLinear(rgb[0] / 255), toLinear(rgb[1] / 255), toLinear(rgb[2] / 255)];
}
