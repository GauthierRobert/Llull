/**
 * The synced plot strip of render_animation (FR-MOV-21, TR-MOV-19): raster primitives for a strip of `heightPx` under every frame. One band per plotted
 * quantity (own value axis, so unlike units never share a scale), the whole run on a shared time axis 0..`durationS`, the datasheet limit lines, and a
 * cursor at the frame time. The static part is built once; only the cursor depends on the frame.
 */

import type { ParsedFont } from '../../../lib/font/font';
import { clamp } from '../../../lib/clamp';
import { significantNumber } from '../../../lib/compactNumber';
import { maxOf, minOf } from '../../../lib/arrayExtrema';
import { appendAll } from '../../../lib/appendAll';
import type { Vec2 } from '../../../model/vectors';
import { OVERLAY_Z, type OverlayFill, type OverlayPrimitives, type OverlayStroke, type Rgb } from './rasterOverlay';
import { placeText } from './overlayText';
import type { PlotSeries } from './types';

const PANEL: Rgb = [22, 22, 38];
const INK: Rgb = [232, 232, 244];
const AXIS: Rgb = [90, 90, 120];
const CURSOR: Rgb = [255, 255, 255];
const CONTINUOUS: Rgb = [255, 190, 70];
const HARD: Rgb = [255, 96, 96];
const CURVES: readonly Rgb[] = [
  [255, 210, 74],
  [74, 216, 255],
  [255, 111, 168],
];
/** Margin around the bands and the label column to the left of the time axis, px. */
const MARGIN = 6;

export interface PlotBand {
  readonly id: string;
  readonly unit: string;
  readonly min: number;
  readonly max: number;
  readonly limits: PlotSeries['limits'];
}

export interface PlotStripInput {
  readonly width: number;
  readonly heightPx: number;
  readonly font: ParsedFont | null;
  readonly series: readonly PlotSeries[];
  /** Length of the shared time axis, s (the source duration). */
  readonly durationS: number;
}

export interface PlotStrip {
  /** x (px, from the strip's left edge) of the cursor at time `tS`: left + tS / durationS × (right - left), clamped to the axis. */
  readonly cursorX: (tS: number) => number;
  readonly left: number;
  readonly right: number;
  readonly bands: readonly PlotBand[];
  /** The primitives of the frame at `tS` (strip coordinates: y 0 is the top of the strip). */
  readonly at: (tS: number) => OverlayPrimitives;
}

const rectangle = (left: number, top: number, right: number, bottom: number): Vec2[] => [
  [left, top],
  [right, top],
  [right, bottom],
  [left, bottom],
];

/**
 * Per pixel column (x rounded to a whole pixel) the first, lowest, highest and last point, in time order: at most 4 points per column and no spike
 * lost. Deterministic (ties keep the earlier point).
 */
function decimated(points: readonly Vec2[]): Vec2[] {
  const out: Vec2[] = [];
  let i = 0;
  while (i < points.length) {
    const column = Math.round(points[i]?.[0] ?? 0);
    let end = i;
    while (end + 1 < points.length && Math.round(points[end + 1]?.[0] ?? 0) === column) end += 1;
    const run = points.slice(i, end + 1);
    const lowest = run.reduce((best, p) => (p[1] < best[1] ? p : best));
    const highest = run.reduce((best, p) => (p[1] > best[1] ? p : best));
    const kept = new Set<Vec2>([run[0] as Vec2, lowest, highest, run[run.length - 1] as Vec2]);
    appendAll(
      out,
      run.filter((p) => kept.has(p)),
    );
    i = end + 1;
  }
  return out;
}

const bandOf = (series: PlotSeries): PlotBand => {
  const values = [...series.values, ...series.limits.map((limit) => limit.value)];
  const [min, max] = values.length === 0 ? [0, 1] : [minOf(values), maxOf(values)];
  return { id: series.id, unit: series.unit, min, max, limits: series.limits };
};

/** The strip of `input`. */
export function plotStripOf(input: PlotStripInput): PlotStrip {
  const { width, heightPx, font, series, durationS } = input;
  const bands = series.map(bandOf);
  const cap = clamp(Math.round(heightPx / (Math.max(1, bands.length) * 5)), 7, 13);
  const left = clamp(Math.round(width * 0.04), 24, 64);
  const right = width - MARGIN;
  const axisRow = cap + MARGIN;
  const top = MARGIN / 2;
  const bandHeight = (heightPx - axisRow - top) / Math.max(1, bands.length);
  const cursorX = (tS: number): number => left + clamp(durationS > 0 ? tS / durationS : 0, 0, 1) * (right - left);
  const fills: OverlayFill[] = [{ color: PANEL, z: OVERLAY_Z.panel, loops: [rectangle(0, 0, width, heightPx)] }];
  const strokes: OverlayStroke[] = [];
  /** `content`, or `fallback` when it is wider than the plot area. */
  const text = (content: string, x: number, baseline: number, align: 'left' | 'right', fallback = content): void => {
    if (font === null) return;
    let placed = placeText(font, content, cap, x, baseline, align, INK, OVERLAY_Z.text);
    if (placed.width > right - left) placed = placeText(font, fallback, cap, x, baseline, align, INK, OVERLAY_Z.text);
    appendAll(fills, placed.fills);
    appendAll(strokes, placed.strokes);
  };
  series.forEach((entry, i) => {
    const band = bands[i];
    if (band === undefined) return;
    const y0 = top + i * bandHeight;
    const [plotTop, plotBottom] = [y0 + cap + MARGIN, y0 + bandHeight - MARGIN / 2];
    const span = band.max - band.min;
    const [lo, hi] = span > 0 ? [band.min, band.max] : [band.min - 1, band.max + 1];
    const yOf = (value: number): number => plotBottom - ((value - lo) / (hi - lo)) * (plotBottom - plotTop);
    strokes.push({
      color: AXIS,
      z: OVERLAY_Z.trace,
      halfWidth: 0.6,
      points: [
        [left, plotBottom],
        [right, plotBottom],
      ],
    });
    for (const limit of band.limits) {
      const hard = limit.label !== 'continuous';
      strokes.push({
        color: hard ? HARD : CONTINUOUS,
        z: OVERLAY_Z.trace - 10,
        halfWidth: 0.8,
        points: [
          [left, yOf(limit.value)],
          [right, yOf(limit.value)],
        ],
      });
    }
    const points = entry.times.map((t, k): Vec2 => [cursorX(t), yOf(entry.values[k] ?? 0)]);
    const color = CURVES[i % CURVES.length] ?? INK;
    strokes.push({ color, z: OVERLAY_Z.ring, halfWidth: 1.1, points: decimated(points) });
    const limits = band.limits.map((limit) => `${limit.label} ${significantNumber(limit.value, 4)}`).join(', ');
    const head = `${band.id} (${band.unit})  ${significantNumber(band.min, 4)} .. ${significantNumber(band.max, 4)}`;
    text(limits === '' ? head : `${head}  limits: ${limits}`, left, y0 + cap, 'left', head);
  });
  text('0 s', left, heightPx - MARGIN / 2, 'left');
  text(`${significantNumber(durationS, 5)} s`, right, heightPx - MARGIN / 2, 'right');
  const at = (tS: number): OverlayPrimitives => {
    const x = cursorX(tS);
    const cursor: OverlayStroke = {
      color: CURSOR,
      z: OVERLAY_Z.dot,
      halfWidth: 0.9,
      points: [
        [x, top],
        [x, heightPx - axisRow],
      ],
    };
    return { fills, strokes: [...strokes, cursor] };
  };
  return { cursorX, left, right, bands, at };
}
