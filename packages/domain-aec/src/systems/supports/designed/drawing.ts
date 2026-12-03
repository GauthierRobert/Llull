/** Sheet of one designed support (`export_support_drawing`): the front view across the run: posts, beam / arm, the pipe at its station, the base plane, the dimensions and the member table with the statics. */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { appendAll } from '@lib/appendAll';
import { SCALES, SHEET, VIEW_HEIGHT, n, rect, type Primitive } from '../sheet';
import type { DesignedAnalysis } from './analysis';
import type { ResolvedDesigned } from './resolve';

const VIEW_WIDTH = 260;
const MARGIN_MM = 200;

export function designedSheet(resolved: ResolvedDesigned, analysis: DesignedAnalysis): { primitives: Primitive[]; scale: number } {
  const { designed, pipe, across, depthMm } = resolved;
  const centre = [pipe.point[0], pipe.point[1]] as const;
  const lateral = (point: readonly number[]): number =>
    ((point[0] as number) - centre[0]) * across[0] + ((point[1] as number) - centre[1]) * across[1];
  const xs = resolved.members.flatMap((member) => [lateral(member.from), lateral(member.to)]);
  const [left, right] = [Math.min(minOf(xs), -pipe.odMm / 2) - depthMm / 2, Math.max(maxOf(xs), pipe.odMm / 2) + depthMm / 2];
  const top = Math.max(
    pipe.point[2] + pipe.odMm / 2 + pipe.insulationMm,
    ...resolved.members.flatMap((member) => [member.from[2], member.to[2]]),
  );
  const height = top - resolved.groundMm;
  const width = right - left + 2 * MARGIN_MM;
  const scale =
    SCALES.find((candidate) => height / candidate <= VIEW_HEIGHT && width / candidate <= VIEW_WIDTH) ?? (SCALES.at(-1) as number);
  const x = (mm: number): number => 40 + (mm - left + MARGIN_MM) / scale;
  const y = (z: number): number => 60 + (z - resolved.groundMm) / scale;
  const out: Primitive[] = [...rect(10, 10, SHEET[0] - 10, SHEET[1] - 10)];
  out.push({ kind: 'line', a: [x(left - MARGIN_MM / 2), y(resolved.groundMm)], b: [x(right + MARGIN_MM / 2), y(resolved.groundMm)] });
  for (const member of resolved.members) {
    const [a, b] = [lateral(member.from), lateral(member.to)];
    if (member.role === 'post') appendAll(out, rect(x(a - depthMm / 2), y(member.from[2]), x(a + depthMm / 2), y(member.to[2])));
    else appendAll(out, rect(x(Math.min(a, b)), y(member.from[2] - depthMm / 2), x(Math.max(a, b)), y(member.from[2] + depthMm / 2)));
    out.push({
      kind: 'text',
      at: [x((a + b) / 2) + 2, y((member.from[2] + member.to[2]) / 2)],
      size: 3,
      text: `${member.name.toUpperCase()} ${designed.section} L = ${n(member.lengthMm)}`,
    });
  }
  out.push({ kind: 'circle', c: [x(0), y(pipe.point[2])], r: (pipe.odMm / 2 + pipe.insulationMm) / scale });
  out.push({ kind: 'text', at: [x(0) - 8, y(pipe.point[2]) - 1], size: 3, text: `DN${pipe.dn}` });
  out.push({
    kind: 'text',
    at: [20, SHEET[1] - 25],
    size: 6,
    text: `DESIGNED SUPPORT ${designed.mark}  ${designed.frame.toUpperCase()}  ${designed.section}  SCALE 1:${scale}`,
  });
  const table = [
    `${resolved.members.length} steel members of ${designed.section}`,
    `base ${resolved.groundLabel}  EL +${n(resolved.groundMm)}   pipe underside EL +${n(resolved.topMm)}`,
    analysis.loadN === null
      ? 'load unknown'
      : `P ${n(analysis.loadN)} N  M ${n((analysis.momentNmm ?? 0) / 1000)} N m${analysis.stressMpa === undefined ? '' : `  S ${n(analysis.stressMpa)} MPa`}${analysis.utilisation === undefined ? '' : `  U ${n(analysis.utilisation)}`}`,
  ];
  table.forEach((text, k) => out.push({ kind: 'text', at: [300, 60 - k * 6], size: 3, text }));
  return { primitives: out, scale };
}
