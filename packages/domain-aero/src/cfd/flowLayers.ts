/**
 * Drawing of a recorded flow result as SVG layers (12 CFD M3b): a slice patch as speed / field coloured quads, streamlines as speed coloured
 * segments, and the legend. Pure (decoded files + a projector in, SVG strings out); shared by the `render_view` overlay `cfd` and the
 * `cfd_render` transport. Only what is drawn is thinned (named caps), never the data.
 */

import type { Vec3 } from '@core/model/types';
import { escapeXml } from '@lib/escapeXml';
import { resultColor } from '@lib/isoBands';
import type { SliceFile, StreamlinesFile } from './resultFiles';

/** Named caps of what is drawn: cells a side of a slice, segments of all streamlines. */
const MAX_SLICE_CELLS_PER_SIDE = 96;
const MAX_SEGMENTS = 60_000;
export const UNIT_OF: Readonly<Record<string, string>> = { speed: 'm/s', p: 'Pa', cp: '', ux: 'm/s', uy: 'm/s', uz: 'm/s' };

export interface Range {
  readonly min: number;
  readonly max: number;
}

/** What is cut away: `world` is the section box / cut of the view (false = cut, document units), `screen` the picture frame (false = outside). */
export interface Clip {
  readonly world?: (p: Vec3) => boolean;
  readonly screen?: (p: readonly [number, number]) => boolean;
}

export const fraction = (value: number, range: Range): number =>
  range.max > range.min ? Math.min(1, Math.max(0, (value - range.min) / (range.max - range.min))) : 0.5;

function rangeOf(values: Iterable<number>): Range | null {
  let [min, max] = [Infinity, -Infinity];
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
  }
  return min <= max ? { min, max } : null;
}

export const number3 = (n: number): string => String(Math.round(n * 100) / 100);
/** Element `k` of a decoded file array (the decoder checked its length against the header). */
export const at = (array: Float32Array | Uint32Array, k: number): number => array[k] as number;

/** The slice as coloured quads (one per drawn sample, thinned to MAX_SLICE_CELLS_PER_SIDE a side); polygons drawn, and the value range. Cells whose centre is clipped are not drawn. */
export function sliceLayer(
  slice: SliceFile,
  toScene: (p: Vec3) => [number, number],
  perMetre: number,
  clip: Clip = {},
): { svg: string[]; range: Range | null; cells: number } {
  const range = rangeOf(slice.values);
  const stride = Math.max(1, Math.ceil(slice.samples / MAX_SLICE_CELLS_PER_SIDE));
  const half = 0.5 * stride * slice.spacingM;
  const world = (iu: number, iv: number, du: number, dv: number): Vec3 => {
    const s = iu * slice.spacingM + du;
    const t = iv * slice.spacingM + dv;
    return [
      (slice.origin[0] + s * slice.axisU[0] + t * slice.axisV[0]) * perMetre,
      (slice.origin[1] + s * slice.axisU[1] + t * slice.axisV[1]) * perMetre,
      (slice.origin[2] + s * slice.axisU[2] + t * slice.axisV[2]) * perMetre,
    ];
  };
  const svg: string[] = [];
  if (range === null) return { svg, range, cells: 0 };
  for (const [index, value] of slice.values.entries()) {
    const [iu, iv] = [index % slice.samples, Math.floor(index / slice.samples)];
    if (iu % stride !== 0 || iv % stride !== 0 || !Number.isFinite(value)) continue;
    const centre = world(iu, iv, 0, 0);
    if (clip.world?.(centre) === false || clip.screen?.(toScene(centre)) === false) continue;
    const corners = [
      [-half, -half],
      [half, -half],
      [half, half],
      [-half, half],
    ].map(([du, dv]) => toScene(world(iu, iv, du as number, dv as number)));
    svg.push(
      `    <polygon points="${corners.map(([x, y]) => `${number3(x)},${number3(y)}`).join(' ')}" fill="${resultColor(fraction(value, range))}"/>`,
    );
  }
  return { svg, range, cells: svg.length };
}

/** The streamlines as speed-coloured segments (thinned to MAX_SEGMENTS in all; a segment with a non-finite speed or a clipped end is not drawn); the speed range. */
export function linesLayer(
  file: StreamlinesFile,
  toScene: (p: Vec3) => [number, number],
  perMetre: number,
  clip: Clip = {},
): { svg: string[]; range: Range | null } {
  const range = rangeOf(file.speeds);
  const svg: string[] = [];
  if (range === null) return { svg, range };
  const step = Math.max(1, Math.ceil(file.speeds.length / MAX_SEGMENTS));
  const world = (k: number): Vec3 => [
    at(file.positions, 3 * k) * perMetre,
    at(file.positions, 3 * k + 1) * perMetre,
    at(file.positions, 3 * k + 2) * perMetre,
  ];
  const shown = (p: Vec3, xy: [number, number]): boolean => clip.world?.(p) !== false && clip.screen?.(xy) !== false;
  for (let line = 0; line < file.lineCount; line++) {
    const [from, to] = [at(file.offsets, line), at(file.offsets, line + 1)];
    for (let k = from; k < to - 1; k += step) {
      const speed = at(file.speeds, k);
      if (!Number.isFinite(speed)) continue;
      const next = Math.min(k + step, to - 1);
      const [pa, pb] = [world(k), world(next)];
      const [a, b] = [toScene(pa), toScene(pb)];
      if (!shown(pa, a) || !shown(pb, b)) continue;
      svg.push(
        `    <line x1="${number3(a[0])}" y1="${number3(a[1])}" x2="${number3(b[0])}" y2="${number3(b[1])}" stroke="${resultColor(fraction(speed, range))}"/>`,
      );
    }
  }
  return { svg, range };
}

/** Legend: the colour ramp with the field, unit and min .. max (bottom left of the picture; from the top when the image height is unknown). */
export function legend(label: string, range: Range, height: number | undefined, row: number): string[] {
  const y = height === undefined ? 30 + 38 * row : height - 18 - 38 * row;
  const bars = Array.from(
    { length: 16 },
    (_, k) => `    <rect x="${10 + k * 8}" y="${y}" width="8" height="8" fill="${resultColor(k / 15)}"/>`,
  );
  return [
    `    <text x="10" y="${y - 4}" font-family="sans-serif" font-size="11" fill="#ffffff">${escapeXml(label)}</text>`,
    ...bars,
    `    <text x="10" y="${y + 20}" font-family="sans-serif" font-size="10" fill="#ffffff">${number3(range.min)}</text>`,
    `    <text x="138" y="${y + 20}" text-anchor="end" font-family="sans-serif" font-size="10" fill="#ffffff">${number3(range.max)}</text>`,
  ];
}
