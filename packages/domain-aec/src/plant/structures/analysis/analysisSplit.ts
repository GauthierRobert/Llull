/**
 * Where beams frame into other members (S3P-M11, FR-S3P-19): a member end that lies on another member between its end nodes splits that member there, so the analysis model is
 * connected. Positions are mm along the member from its start; the split members keep the element id plus `/<k>` (k from 1 along the axis).
 */

import type { Vec3 } from '@core/model/types';
import type { SteelBar } from '../../../industrial/steelDesign/steelMemberBars';

const ON_AXIS_MM = 1;
const GRID_CELL_MM = 2000;
const MAX_CELLS_PER_MEMBER = 4096;
const SAME_MM = 0.01;

/** Distance from `point` to the segment a-b and the fraction along it (unclamped). */
function toSegment(point: Vec3, a: Vec3, b: Vec3): { distance: number; along: number } {
  const axis: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const length2 = axis[0] * axis[0] + axis[1] * axis[1] + axis[2] * axis[2];
  const offset: Vec3 = [point[0] - a[0], point[1] - a[1], point[2] - a[2]];
  const along = length2 === 0 ? 0 : (offset[0] * axis[0] + offset[1] * axis[1] + offset[2] * axis[2]) / length2;
  const t = Math.min(1, Math.max(0, along));
  const nearest: Vec3 = [a[0] + axis[0] * t, a[1] + axis[1] * t, a[2] + axis[2] * t];
  return { distance: Math.hypot(point[0] - nearest[0], point[1] - nearest[1], point[2] - nearest[2]), along };
}

/** Members by grid cell of their bounding box (a member spanning more than MAX_CELLS_PER_MEMBER cells is listed in `wide`). */
function memberGrid(bars: readonly SteelBar[]): { cells: Map<string, number[]>; wide: number[] } {
  const cells = new Map<string, number[]>();
  const wide: number[] = [];
  bars.forEach((bar, index) => {
    const low = [0, 1, 2].map((axis) =>
      Math.floor((Math.min(bar.start[axis] as number, bar.end[axis] as number) - ON_AXIS_MM) / GRID_CELL_MM),
    );
    const high = [0, 1, 2].map((axis) =>
      Math.floor((Math.max(bar.start[axis] as number, bar.end[axis] as number) + ON_AXIS_MM) / GRID_CELL_MM),
    );
    const count = (high[0] as number) - (low[0] as number) + 1;
    if (count * ((high[1] as number) - (low[1] as number) + 1) * ((high[2] as number) - (low[2] as number) + 1) > MAX_CELLS_PER_MEMBER) {
      wide.push(index);
      return;
    }
    for (let x = low[0] as number; x <= (high[0] as number); x++)
      for (let y = low[1] as number; y <= (high[1] as number); y++)
        for (let z = low[2] as number; z <= (high[2] as number); z++) {
          const key = `${x},${y},${z}`;
          const list = cells.get(key);
          if (list === undefined) cells.set(key, [index]);
          else list.push(index);
        }
  });
  return { cells, wide };
}

export interface Joint {
  /** The member whose end lies on `host`. */
  readonly member: string;
  readonly end: 'start' | 'end';
  readonly host: string;
  /** The host's index in the bar list and the position along it, mm from its start. */
  readonly hostIndex: number;
  readonly alongMm: number;
  /** The end point of `member` (the node the host is cut at). */
  readonly point: Vec3;
}

/** Every member end that lies on another member strictly between its end points, in member order (the first host found by index when several). */
export function jointsOf(bars: readonly SteelBar[], isNode: (a: Vec3, b: Vec3) => boolean): Joint[] {
  const grid = memberGrid(bars);
  const found: Joint[] = [];
  bars.forEach((bar, index) => {
    for (const end of ['start', 'end'] as const) {
      const point = bar[end];
      const cell = point.map((value) => Math.floor(value / GRID_CELL_MM)).join(',');
      for (const other of [...new Set([...(grid.cells.get(cell) ?? []), ...grid.wide])].sort((a, b) => a - b)) {
        const host = bars[other];
        if (host === undefined || other === index || isNode(host.start, point) || isNode(host.end, point)) continue;
        const { distance, along } = toSegment(point, host.start, host.end);
        if (distance <= ON_AXIS_MM && along > 0 && along < 1) {
          found.push({ member: bar.id, end, host: host.id, hostIndex: other, alongMm: along * host.length, point });
          break;
        }
      }
    }
  });
  return found;
}

/** The cuts (position mm from the start, and the node point) of each host bar index, ascending, distinct positions. */
export function cutsByHost(joints: readonly Joint[]): Map<number, Array<{ readonly alongMm: number; readonly point: Vec3 }>> {
  const cuts = new Map<number, Array<{ readonly alongMm: number; readonly point: Vec3 }>>();
  for (const joint of joints) {
    const list = cuts.get(joint.hostIndex) ?? [];
    if (!list.some((cut) => Math.abs(cut.alongMm - joint.alongMm) < SAME_MM)) list.push({ alongMm: joint.alongMm, point: joint.point });
    cuts.set(joint.hostIndex, list);
  }
  for (const list of cuts.values()) list.sort((a, b) => a.alongMm - b.alongMm);
  return cuts;
}
