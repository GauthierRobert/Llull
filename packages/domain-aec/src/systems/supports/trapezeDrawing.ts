/**
 * Sheet of one trapeze (`export_support_drawing`, FR-SVC-09): the front view across the strut — strut, rods / posts, structure parts, the structure plane or steel level,
 * the pipes as circles at their stations along the strut — with the dimensions (stations, rod lengths, strut level) and a component table with the analysis result.
 * @invariant pure; sheet mm, y up, scale 1:n with n the smallest of the sheet scales that fits
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { appendAll } from '@lib/appendAll';
import { SCALES, SHEET, VIEW_HEIGHT, n, rect, type Primitive } from './sheet';
import type { ResolvedTrapeze } from './resolveTrapeze';
import { rodStack } from './trapezeBodies';
import type { TrapezeAnalysis } from './trapezeAnalysis';

/** Drawn width available for the front view, sheet mm, and the margin either side of the span, model mm. */
const VIEW_WIDTH = 260;
const MARGIN_MM = 150;

export function trapezeSheet(resolved: ResolvedTrapeze, analysis: TrapezeAnalysis): { primitives: Primitive[]; scale: number } {
  const { trapeze } = resolved;
  const stacks = [rodStack(resolved, 0), rodStack(resolved, 1)] as const;
  const levels = [
    resolved.topMm,
    resolved.bottomMm,
    ...stacks.flatMap((stack) => [...stack.connector, ...stack.structure]),
    ...resolved.services.map((item) => item.carrier.point[2] + item.carrier.halfDepthMm),
  ];
  const [low, high] = [minOf(levels), maxOf(levels)];
  const scale =
    SCALES.find((candidate) => (high - low) / candidate <= VIEW_HEIGHT && (trapeze.spanMm + 2 * MARGIN_MM) / candidate <= VIEW_WIDTH) ??
    (SCALES.at(-1) as number);
  const x = (mm: number): number => 40 + (mm + MARGIN_MM) / scale;
  const y = (z: number): number => 60 + (z - low) / scale;
  const out: Primitive[] = [...rect(10, 10, SHEET[0] - 10, SHEET[1] - 10)];
  appendAll(out, rect(x(0), y(resolved.bottomMm), x(trapeze.spanMm), y(resolved.topMm)));
  for (const side of [0, 1] as const) {
    const stack = stacks[side];
    const at = x(side === 0 ? 0 : trapeze.spanMm);
    out.push({ kind: 'line', a: [at, y(stack.connector[0])], b: [at, y(stack.connector[1])] });
    appendAll(out, rect(at - 4, y(stack.structure[0]), at + 4, y(stack.structure[1])));
    const rod = resolved.rods[side];
    out.push({
      kind: 'text',
      at: [at + 5, (y(stack.connector[0]) + y(stack.connector[1])) / 2],
      size: 3,
      text: `${trapeze.mounting === 'hung' ? 'ROD' : 'POST'} L = ${n(rod.lengthMm)}  ${rod.bearing.label}  EL +${n(rod.bearing.steelLevelMm)}`,
    });
  }
  for (const item of resolved.services) {
    const { carrier } = item;
    if (carrier.kind === 'pipe') out.push({ kind: 'circle', c: [x(item.xMm), y(carrier.point[2])], r: carrier.halfWidthMm / scale });
    else
      appendAll(
        out,
        rect(
          x(item.xMm - carrier.halfWidthMm),
          y(carrier.point[2] - carrier.halfDepthMm),
          x(item.xMm + carrier.halfWidthMm),
          y(carrier.point[2] + carrier.halfDepthMm),
        ),
      );
    out.push({
      kind: 'text',
      at: [x(item.xMm) - 8, y(item.carrier.point[2]) - 1],
      size: 3,
      text: `${item.index + 1}: x ${n(item.xMm)}  ${item.carrier.label}`,
    });
  }
  out.push({
    kind: 'text',
    at: [20, SHEET[1] - 25],
    size: 6,
    text: `TRAPEZE ${trapeze.mark}  ${trapeze.strut} (${trapeze.mounting})  SPAN ${n(trapeze.spanMm)}  SCALE 1:${scale}`,
  });
  const table = [
    `1  strut  ${trapeze.strut}  top EL +${n(resolved.topMm)}`,
    `2  ${trapeze.mounting === 'hung' ? 'rods' : 'posts'}  2 x ${analysis.connector?.row.type ?? '(not selected)'}${analysis.connector?.row.diameter === undefined ? '' : ` ${analysis.connector.row.diameter}`}`,
    ...(resolved.structure === undefined ? [] : [`3  structure part  2 x ${resolved.structure.row.type}`]),
    ...(analysis.beam === undefined
      ? ['load unknown']
      : [
          `R ${n(analysis.beam.reactionLeftN)} / ${n(analysis.beam.reactionRightN)} N  M ${n(analysis.beam.momentNmm / 1000)} N m${analysis.strut?.stressMpa === undefined ? '' : `  S ${n(analysis.strut.stressMpa)} MPa`}`,
        ]),
  ];
  table.forEach((text, k) => out.push({ kind: 'text', at: [300, 60 - k * 6], size: 3, text }));
  return { primitives: out, scale };
}
