/** Sheet furniture of a drawing in paper mm: primitive helpers, frame and title block, report tables, key plan and revision clouds. Pure. */

import type { Vec2 } from '@core/model/vectors';
import { maxOf, minOf } from '@lib/arrayExtrema';
import type { DrawPrimitive, Stroke } from './primitives';
import type { KeyPlanVolume, TableRow } from './read';

export const line = (layer: string, stroke: Stroke, a: Vec2, b: Vec2, colour: DrawPrimitive['colour'] = 'black'): DrawPrimitive => ({
  t: 'line',
  layer,
  stroke,
  colour,
  a,
  b,
});

export const poly = (
  layer: string,
  stroke: Stroke,
  points: readonly Vec2[],
  closed: boolean,
  colour: DrawPrimitive['colour'] = 'black',
): DrawPrimitive => ({ t: 'poly', layer, stroke, colour, points, closed });

export const label = (
  layer: string,
  at: Vec2,
  size: number,
  text: string,
  anchor: 'start' | 'middle' | 'end' = 'start',
  rotation = 0,
): DrawPrimitive => ({ t: 'text', layer, stroke: 'thin', colour: 'black', at, size, text, anchor, rotation });

export const rect = (layer: string, stroke: Stroke, x0: number, y0: number, x1: number, y1: number): DrawPrimitive =>
  poly(
    layer,
    stroke,
    [
      [x0, y0],
      [x1, y0],
      [x1, y1],
      [x0, y1],
    ],
    true,
  );

/** The drawing area (paper mm, y up) left for views and side panels, by border. */
export interface Area {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
}

export const areaOf = (width: number, height: number, framed: boolean): Area =>
  framed ? { x0: 24, y0: 56, x1: width - 14, y1: height - 14 } : { x0: 10, y0: 10, x1: width - 10, y1: height - 10 };

/** Frame (binding margin on the left) and the 3 x 3 title block. */
export function frameAndTitle(
  width: number,
  height: number,
  rows: ReadonlyArray<ReadonlyArray<readonly [string, string]>>,
): DrawPrimitive[] {
  const out: DrawPrimitive[] = [rect('DRW-FRAME', 'frame', 20, 10, width - 10, height - 10)];
  const blockWidth = Math.min(180, width - 30);
  const x = width - 10 - blockWidth;
  const column = blockWidth / 3;
  out.push(rect('DRW-FRAME', 'frame', x, 10, x + blockWidth, 52));
  rows.forEach((cells, row) => {
    const y = 52 - 14 * row;
    if (row > 0) out.push(line('DRW-FRAME', 'frame', [x, y], [x + blockWidth, y]));
    cells.forEach(([name, value], at) => {
      const room = Math.max(4, Math.floor((column - 4) / 1.9));
      out.push(
        label('DRW-TEXT', [x + at * column + 2, y - 3.5], 2, name),
        label('DRW-TEXT', [x + at * column + 2, y - 9], 3.2, value.length > room ? `${value.slice(0, room - 1)}~` : value),
      );
    });
  });
  for (const at of [1, 2]) out.push(line('DRW-FRAME', 'frame', [x + at * column, 10], [x + at * column, 52]));
  return out;
}

const CHAR = 1.3;
const MAX_ROWS = 25;

/** A table with its title; rows beyond 25 are summarised. Returns the primitives and the paper height used. */
export function tablePrimitives(
  title: string,
  columns: readonly string[],
  rows: readonly TableRow[],
  x: number,
  top: number,
): { out: DrawPrimitive[]; used: number } {
  const shown = rows.slice(0, MAX_ROWS);
  const widths = columns.map(
    (column, at) => Math.max(column.length, maxOf([0, ...shown.map((row) => (row.cells[at] ?? '').length)])) * CHAR + 2,
  );
  const total = widths.reduce((sum, width) => sum + width, 0);
  const out: DrawPrimitive[] = [label('DRW-TABLE', [x, top - 3], 2.8, title)];
  let y = top - 6;
  const all = [{ cells: columns }, ...shown];
  all.forEach((row) => {
    let cursor = x;
    out.push(rect('DRW-TABLE', 'thin', x, y - 3.6, x + total, y));
    row.cells.forEach((cell, at) => {
      out.push(label('DRW-TABLE', [cursor + 1, y - 2.6], 2, cell));
      cursor += widths[at] ?? 0;
    });
    y -= 3.6;
  });
  if (rows.length > shown.length) {
    out.push(label('DRW-TABLE', [x, y - 2.6], 2, `... ${rows.length - shown.length} more row(s)`));
    y -= 3.6;
  }
  return { out, used: top - y + 4 };
}

/** Key plan: the drawing volumes in plan, the volume of this drawing shaded, fitted to the box `[x0, y0, x1, y1]`. */
export function keyPlanPrimitives(volumes: readonly KeyPlanVolume[], current: string | undefined, box: Area): DrawPrimitive[] {
  const out: DrawPrimitive[] = [
    rect('DRW-KEYPLAN', 'thin', box.x0, box.y0, box.x1, box.y1),
    label('DRW-KEYPLAN', [box.x0, box.y1 + 1.5], 2.8, 'KEY PLAN'),
  ];
  if (volumes.length === 0) return out;
  const [minX, minY] = [minOf(volumes.map((volume) => volume.min[0])), minOf(volumes.map((volume) => volume.min[1]))];
  const [maxX, maxY] = [maxOf(volumes.map((volume) => volume.max[0])), maxOf(volumes.map((volume) => volume.max[1]))];
  const fit = Math.min((box.x1 - box.x0 - 6) / Math.max(maxX - minX, 1), (box.y1 - box.y0 - 6) / Math.max(maxY - minY, 1));
  const at = (x: number, y: number): Vec2 => [box.x0 + 3 + (x - minX) * fit, box.y0 + 3 + (y - minY) * fit];
  for (const volume of volumes) {
    const [a, b] = [at(volume.min[0], volume.min[1]), at(volume.max[0], volume.max[1])];
    const shape = rect('DRW-KEYPLAN', 'visible', a[0], a[1], b[0], b[1]);
    out.push(shape.t === 'poly' && volume.id === current ? { ...shape, fill: 'grey' } : shape);
    out.push(label('DRW-KEYPLAN', [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2 - 0.8], 2, volume.name, 'middle'));
  }
  return out;
}

/** A revision cloud around `bounds` (paper rect): scallops of about 4 mm bulging outward. */
export function cloudPrimitive(bounds: Area): DrawPrimitive {
  const corners: Vec2[] = [
    [bounds.x0, bounds.y0],
    [bounds.x1, bounds.y0],
    [bounds.x1, bounds.y1],
    [bounds.x0, bounds.y1],
  ];
  const points: Vec2[] = [];
  corners.forEach((from, index) => {
    const to = corners[(index + 1) % 4] as Vec2;
    const [dx, dy] = [to[0] - from[0], to[1] - from[1]];
    const length = Math.hypot(dx, dy);
    const count = Math.max(1, Math.round(length / 4));
    const normal: Vec2 = [dy / Math.max(length, 1e-9), -dx / Math.max(length, 1e-9)];
    for (let k = 0; k < count; k += 1) {
      const a: Vec2 = [from[0] + (dx * k) / count, from[1] + (dy * k) / count];
      const b: Vec2 = [from[0] + (dx * (k + 1)) / count, from[1] + (dy * (k + 1)) / count];
      const [mid, radius] = [[(a[0] + b[0]) / 2, (a[1] + b[1]) / 2] as const, Math.hypot(b[0] - a[0], b[1] - a[1]) / 2];
      points.push(a);
      for (let t = 1; t <= 4; t += 1) {
        const angle = (Math.PI * t) / 5;
        points.push([
          mid[0] + (a[0] - mid[0]) * Math.cos(angle) + normal[0] * radius * Math.sin(angle),
          mid[1] + (a[1] - mid[1]) * Math.cos(angle) + normal[1] * radius * Math.sin(angle),
        ]);
      }
    }
  });
  return poly('DRW-REV', 'rev', points, true, 'red');
}
