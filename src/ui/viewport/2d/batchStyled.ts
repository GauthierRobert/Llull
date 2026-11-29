// Styled `line` entities (dashed / weighted) kept in the batch: grouped by resolved style, one dash-cut buffer per group, one drawing-wide dash budget.

import * as THREE from 'three';
import type { LineEntity } from '@core/model/types';
import { dashPositions } from '@core/geometry/dashPattern';
import { MM_PER_UNIT } from '@core/model/units';
import type { CadDocument } from '@core/model/types';
import { localToWorld2D } from './snapping/geometry';
import { type ShapeLineStyle, lineStyleOf } from './entities/useLineStyle';

/** Dashes cut across ALL styled lines of one drawing at most; lines past it are drawn solid (a 10 000-line dashed layer stays bounded). */
export const DASH_BUDGET = 400000;

export interface LineGroup extends ShapeLineStyle {
  readonly key: string;
  readonly lines: LineEntity[];
}

/** @pure `lines` grouped by their resolved style, in first-seen order. */
export function groupByStyle(
  lines: ReadonlyArray<LineEntity>,
  layers: CadDocument['layers'],
  units: CadDocument['units'],
  showLineweight: boolean,
): LineGroup[] {
  const groups = new Map<string, LineGroup>();
  for (const line of lines) {
    const style = lineStyleOf(line, layers, MM_PER_UNIT[units], showLineweight);
    const key = `${style.widthPx}|${style.pattern.join(',')}`;
    const group = groups.get(key) ?? { ...style, key, lines: [] };
    group.lines.push(line);
    groups.set(key, group);
  }
  return [...groups.values()];
}

export interface StyledBatch {
  readonly anchor: [number, number, number];
  /** Flat xyz segment pairs relative to `anchor`, already cut into dashes. */
  readonly positions: number[];
  readonly colors: number[];
}

/** @invariant colors.length === positions.length; `budget.remaining` drops by the dashes emitted */
export function buildStyledBatch(
  lines: ReadonlyArray<LineEntity>,
  pattern: ReadonlyArray<number>,
  budget: { remaining: number },
): StyledBatch {
  const first = lines[0];
  const [anchorX, anchorY] = first ? localToWorld2D(first, first.start[0], first.start[1]) : [0, 0];
  const anchorZ = first?.position[2] ?? 0;
  const [positions, colors] = [new Array<number>(), new Array<number>()];
  const color = new THREE.Color();
  for (const line of lines) {
    const [startX, startY] = localToWorld2D(line, line.start[0], line.start[1]);
    const [endX, endY] = localToWorld2D(line, line.end[0], line.end[1]);
    const z = line.position[2] - anchorZ;
    const cut = dashPositions(
      [startX - anchorX, startY - anchorY, z, endX - anchorX, endY - anchorY, z],
      true,
      pattern,
      Math.max(1, budget.remaining),
    );
    budget.remaining -= cut.length / 6;
    color.set(line.color);
    for (let at = 0; at < cut.length; at += 3) {
      positions.push(cut[at] as number, cut[at + 1] as number, cut[at + 2] as number);
      colors.push(color.r, color.g, color.b);
    }
  }
  return { anchor: [anchorX, anchorY, anchorZ], positions, colors };
}
