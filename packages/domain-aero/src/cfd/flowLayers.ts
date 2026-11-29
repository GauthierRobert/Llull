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

const fraction = (value: number, range: Range): number =>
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

const number3 = (n: number): string => String(Math.round(n * 100) / 100);

/** The slice as coloured quads (one per drawn sample, thinned to MAX_SLICE_CELLS_PER_SIDE a side); polygons drawn, and the value range. */
export function sliceLayer(
  slice: SliceFile,
  toScene: (p: Vec3) => [number, number],
  perMetre: number,
): { svg: string[]; range: Range | null; cells: number } {
  const range = rangeOf(slice.values);
  const stride = Math.max(1, Math.ceil(slice.samples / MAX_SLICE_CELLS_PER_SIDE));
  const half = 0.5 * stride * slice.spacingM;
  const point = (iu: number, iv: number, du: number, dv: number): [number, number] => {
    const s = iu * slice.spacingM + du;
    const t = iv * slice.spacingM + dv;
    return toScene([
      (slice.origin[0] + s * slice.axisU[0] + t * slice.axisV[0]) * perMetre,
      (slice.origin[1] + s * slice.axisU[1] + t * slice.axisV[1]) * perMetre,
      (slice.origin[2] + s * slice.axisU[2] + t * slice.axisV[2]) * perMetre,
    ]);
  };
  const svg: string[] = [];
  if (range === null) return { svg, range, cells: 0 };
  for (let iv = 0; iv < slice.samples; iv += stride)
    for (let iu = 0; iu < slice.samples; iu += stride) {
      const value = slice.values[iv * slice.samples + iu] ?? Number.NaN;
      if (!Number.isFinite(value)) continue;
      const corners = [point(iu, iv, -half, -half), point(iu, iv, half, -half), point(iu, iv, half, half), point(iu, iv, -half, half)];
      svg.push(
        `    <polygon points="${corners.map(([x, y]) => `${number3(x)},${number3(y)}`).join(' ')}" fill="${resultColor(fraction(value, range))}"/>`,
      );
    }
  return { svg, range, cells: svg.length };
}

/** The streamlines as speed-coloured segments (thinned to MAX_SEGMENTS in all); the speed range. */
export function linesLayer(
  file: StreamlinesFile,
  toScene: (p: Vec3) => [number, number],
  perMetre: number,
): { svg: string[]; range: Range | null } {
  const range = rangeOf(file.speeds);
  const svg: string[] = [];
  if (range === null) return { svg, range };
  const step = Math.max(1, Math.ceil(file.speeds.length / MAX_SEGMENTS));
  const at = (k: number): [number, number] =>
    toScene([
      (file.positions[3 * k] ?? 0) * perMetre,
      (file.positions[3 * k + 1] ?? 0) * perMetre,
      (file.positions[3 * k + 2] ?? 0) * perMetre,
    ]);
  for (let line = 0; line < file.lineCount; line++) {
    const [from, to] = [file.offsets[line] ?? 0, file.offsets[line + 1] ?? 0];
    for (let k = from; k < to - 1; k += step) {
      const next = Math.min(k + step, to - 1);
      const [a, b] = [at(k), at(next)];
      svg.push(
        `    <line x1="${number3(a[0])}" y1="${number3(a[1])}" x2="${number3(b[0])}" y2="${number3(b[1])}" stroke="${resultColor(fraction(file.speeds[k] ?? 0, range))}"/>`,
      );
    }
  }
  return { svg, range };
}

/** Legend: the colour ramp with the field, unit and min .. max (bottom left of the picture). */
export function legend(label: string, range: Range, height: number, row: number): string[] {
  const y = height - 18 - 38 * row;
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
