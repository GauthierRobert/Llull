/** Labels, elevation texts, grid lines and dimensions of one view (FR-S3P-35): everything a view style adds to the drawn bodies, as primitives plus a list of the texts. Pure. */

import type { Vec2 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { maxOf, minOf } from '@lib/arrayExtrema';
import type { Extent } from '../spaces/volume';
import { renderTemplate } from './fields';
import type { DimensionRule, ViewSpec } from './model';
import type { DrawPrimitive } from './primitives';
import { centreOf, rectOf, type Projection, type Rect } from './project';
import type { DrawingRead } from './read';
import type { Member } from './member';
import { label, line } from './sheet';

export interface DrawLabel {
  readonly kind: 'label' | 'elevation' | 'dimension';
  readonly text: string;
  readonly objectId: string;
  readonly view: string;
  /** Anchor on the sheet, paper mm (y up). */
  readonly sheet: readonly [number, number];
}

/** The view's frame on the sheet: world rect, scale and the paper origin of its lower left corner. */
export interface ViewFrame {
  readonly name: string;
  readonly rect: Rect;
  readonly scale: number;
  readonly origin: Vec2;
  readonly projection: Projection;
  readonly spec: ViewSpec;
}

const TEXT = 2.5;
const round2 = (value: number): number => Math.round(value * 100) / 100 + 0;
const MAX_DIMENSIONS = 40;

export const paperPoint = (frame: ViewFrame, u: number, v: number): Vec2 => [
  frame.origin[0] + (u - frame.rect.u0) / frame.scale,
  frame.origin[1] + (v - frame.rect.v0) / frame.scale,
];

const unionRect = (rects: readonly Rect[]): Rect => ({
  u0: minOf(rects.map((r) => r.u0)),
  v0: minOf(rects.map((r) => r.v0)),
  u1: maxOf(rects.map((r) => r.u1)),
  v1: maxOf(rects.map((r) => r.v1)),
});

/** The part with the longest projected diagonal: where a label sits. */
function anchorOf(frame: ViewFrame, parts: readonly Extent[]): Rect {
  const rects = parts.map((part) => rectOf(frame.projection, part));
  let best = rects[0] as Rect;
  for (const candidate of rects)
    if (Math.hypot(candidate.u1 - candidate.u0, candidate.v1 - candidate.v0) > Math.hypot(best.u1 - best.u0, best.v1 - best.v0))
      best = candidate;
  return best;
}

function elevationTexts(member: Member, rule: DimensionRule, runLike: boolean): string[] {
  if (rule.elevations !== true) return [];
  if (runLike)
    return String(member.properties['cl'] ?? '') === ''
      ? []
      : String(member.properties['cl'])
          .split(', ')
          .map((level) => `CL EL ${level}`);
  return [`TOP EL ${String(member.properties['top'])}`];
}

/** Label and elevation texts of every drawn member, stacked above their anchor part. */
export function memberTexts(
  read: DrawingRead,
  frame: ViewFrame,
  members: ReadonlyArray<{ member: Member; parts: readonly Extent[] }>,
): { primitives: DrawPrimitive[]; labels: DrawLabel[] } {
  const primitives: DrawPrimitive[] = [];
  const labels: DrawLabel[] = [];
  for (const { member, parts } of members) {
    if (parts.length === 0) continue;
    const anchor = centreOf(anchorOf(frame, parts));
    const texts: Array<{ kind: DrawLabel['kind']; text: string }> = [];
    for (const rule of member.rules) {
      for (const reference of rule.label ?? []) {
        const template = read.templates[reference];
        const text = template === undefined ? null : renderTemplate(template, member.properties);
        if (text !== null) texts.push({ kind: 'label', text });
      }
      const runLike = rule.filter.kinds.some((kind) => kind.endsWith('_run'));
      for (const text of elevationTexts(member, rule.dimension ?? {}, runLike)) texts.push({ kind: 'elevation', text });
    }
    const seen = new Set<string>();
    let stack = 0;
    for (const entry of texts) {
      if (seen.has(entry.text)) continue;
      seen.add(entry.text);
      const at = paperPoint(frame, anchor[0], anchor[1]);
      const sheet: [number, number] = [round2(at[0]), round2(at[1] + 2.2 + 3.2 * stack)];
      primitives.push(label('DRW-TEXT', sheet, TEXT, entry.text, 'middle'));
      labels.push({ kind: entry.kind, text: entry.text, objectId: member.object.id, view: frame.name, sheet });
      stack += 1;
    }
  }
  return { primitives, labels };
}

/** Grid lines of the window (chain-dotted, with their marks) in the views whose horizontal or vertical axis they cross. */
export function gridPrimitives(read: DrawingRead, frame: ViewFrame): DrawPrimitive[] {
  const out: DrawPrimitive[] = [];
  const { projection, rect } = frame;
  for (const grid of read.grids) {
    const axis = grid.axis === 'x' ? 0 : 1;
    if (axis === projection.uAxis) {
      const u = projection.uSign * grid.at;
      if (u < rect.u0 || u > rect.u1) continue;
      const [a, b] = [paperPoint(frame, u, rect.v0), paperPoint(frame, u, rect.v1)];
      out.push(line('DRW-GRID', 'centre', a, b, 'grey'), label('DRW-GRID', [b[0], b[1] + 1.5], 2.5, grid.mark, 'middle'));
    } else if (projection.vAxis === 1 && axis === 1) {
      if (grid.at < rect.v0 || grid.at > rect.v1) continue;
      const [a, b] = [paperPoint(frame, rect.u0, grid.at), paperPoint(frame, rect.u1, grid.at)];
      out.push(line('DRW-GRID', 'centre', a, b, 'grey'), label('DRW-GRID', [a[0] - 3, a[1] - 0.8], 2.5, grid.mark, 'middle'));
    }
  }
  return out;
}

interface Target {
  readonly u?: number;
  readonly v?: number;
}

/** Targets (view coordinates) of a dimension rule for `member`: grid lines, or the clipped-extent centres of the other equipment. */
function targetsOf(read: DrawingRead, frame: ViewFrame, member: Member, to: 'grid' | 'equipment_centres'): Target[] {
  const { projection } = frame;
  if (to === 'grid') {
    return read.grids.flatMap((grid): Target[] => {
      const axis = grid.axis === 'x' ? 0 : 1;
      if (axis === projection.uAxis) return [{ u: projection.uSign * grid.at }];
      return projection.vAxis === 1 ? [{ v: grid.at }] : [];
    });
  }
  return read.members
    .filter((other) => other.object.kind === 'equipment' && other.object.id !== member.object.id)
    .map((other): Target => {
      const centre = centreOf(unionRect(other.parts.map((part) => rectOf(projection, part))));
      return projection.vAxis === 1 ? { u: centre[0], v: centre[1] } : { u: centre[0] };
    });
}

const nearest = (values: readonly number[], from: number): number | undefined =>
  values.filter((value) => Math.abs(value - from) > 0.5).sort((a, b) => Math.abs(a - from) - Math.abs(b - from) || a - b)[0];

function dimensionLine(text: string, a: Vec2, b: Vec2, vertical: boolean): DrawPrimitive[] {
  const tick = 1.2;
  const mid: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
  const ticks = [a, b].map((p) => line('DRW-DIM', 'dim', [p[0] - tick, p[1] - tick], [p[0] + tick, p[1] + tick]));
  return [
    line('DRW-DIM', 'dim', a, b),
    ...ticks,
    vertical
      ? label('DRW-DIM', [mid[0] - 1, mid[1]], 2.2, text, 'middle', 90)
      : label('DRW-DIM', [mid[0], mid[1] + 1], 2.2, text, 'middle'),
  ];
}

/** Dimensions of the members whose rule has `to`: one horizontal and one vertical (plan) per member to the nearest target, stacked along the view edges. */
export function dimensionPrimitives(
  read: DrawingRead,
  frame: ViewFrame,
  members: ReadonlyArray<{ member: Member; parts: readonly Extent[] }>,
): { primitives: DrawPrimitive[]; labels: DrawLabel[] } {
  const primitives: DrawPrimitive[] = [];
  const labels: DrawLabel[] = [];
  let [horizontal, vertical] = [0, 0];
  for (const { member, parts } of members) {
    const to = member.rules.map((rule) => rule.dimension?.to).find((target) => target !== undefined);
    if (to === undefined || parts.length === 0 || horizontal + vertical >= MAX_DIMENSIONS) continue;
    const reference = centreOf(unionRect(parts.map((part) => rectOf(frame.projection, part))));
    const targets = targetsOf(read, frame, member, to);
    const u = nearest(
      targets.flatMap((target) => (target.u === undefined ? [] : [target.u])),
      reference[0],
    );
    const v = nearest(
      targets.flatMap((target) => (target.v === undefined ? [] : [target.v])),
      reference[1],
    );
    const at = paperPoint(frame, reference[0], reference[1]);
    if (u !== undefined) {
      const y = frame.origin[1] + 4 + 4 * horizontal;
      const [a, b] = [paperPoint(frame, reference[0], frame.rect.v0), paperPoint(frame, u, frame.rect.v0)];
      const text = String(Math.round(Math.abs(u - reference[0])));
      appendAll(primitives, [
        line('DRW-DIM', 'dim', at, [at[0], y]),
        line('DRW-DIM', 'dim', [b[0], b[1]], [b[0], y]),
        ...dimensionLine(text, [a[0], y], [b[0], y], false),
      ]);
      labels.push({
        kind: 'dimension',
        text,
        objectId: member.object.id,
        view: frame.name,
        sheet: [round2((a[0] + b[0]) / 2), round2(y + 1)],
      });
      horizontal += 1;
    }
    if (v !== undefined) {
      const x = frame.origin[0] + 4 + 4 * vertical;
      const [a, b] = [paperPoint(frame, frame.rect.u0, reference[1]), paperPoint(frame, frame.rect.u0, v)];
      const text = String(Math.round(Math.abs(v - reference[1])));
      appendAll(primitives, [
        line('DRW-DIM', 'dim', at, [x, at[1]]),
        line('DRW-DIM', 'dim', [b[0], b[1]], [x, b[1]]),
        ...dimensionLine(text, [x, a[1]], [x, b[1]], true),
      ]);
      labels.push({
        kind: 'dimension',
        text,
        objectId: member.object.id,
        view: frame.name,
        sheet: [round2(x - 1), round2((a[1] + b[1]) / 2)],
      });
      vertical += 1;
    }
  }
  return { primitives, labels };
}
