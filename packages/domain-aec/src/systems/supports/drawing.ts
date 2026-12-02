/**
 * `export_support_drawing` (FR-S3P-13, S3P-HSP-09): one A3 sheet per support — side view (along the pipe) and end view (across it) of the pipe, the pipe part,
 * the rod / leg, the structure part and the steel, dimensions to the pipe centreline and to the steel, and a component table. SVG or a minimal DXF (LINE,
 * CIRCLE, TEXT) built from the same primitives; byte-deterministic for the same document.
 * @invariant read-only; drawing units mm on the sheet; model lengths shown in mm at the sheet scale 1:n with n the smallest of 5, 10, 20, 25, 50, 100 that fits
 */

import { own } from '../shared/own';
import { appendAll } from '@lib/appendAll';
import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { refuse } from './codes';
import { supportStack } from './entities';
import { getSupports, type PlacedSupport } from './model';
import { runsOf } from './pipeData';
import { resolveSupport, type ResolvedSupport } from './resolve';

const SHEET: readonly [number, number] = [420, 297];
const VIEW_HEIGHT = 200;
const SCALES = [5, 10, 20, 25, 50, 100] as const;
/** Display: steel drawn this deep / wide when the section is unknown, and the drawn steel length either side, model mm. */
const STEEL_DEPTH_MM = 300;
const STEEL_HALF_LENGTH_MM = 400;

type Primitive =
  | { readonly kind: 'line'; readonly a: readonly [number, number]; readonly b: readonly [number, number] }
  | { readonly kind: 'circle'; readonly c: readonly [number, number]; readonly r: number }
  | { readonly kind: 'text'; readonly at: readonly [number, number]; readonly size: number; readonly text: string };

const n = (value: number): string => (Math.round(value * 1000) / 1000).toString();

function rect(x0: number, y0: number, x1: number, y1: number): Primitive[] {
  return [
    { kind: 'line', a: [x0, y0], b: [x1, y0] },
    { kind: 'line', a: [x1, y0], b: [x1, y1] },
    { kind: 'line', a: [x1, y1], b: [x0, y1] },
    { kind: 'line', a: [x0, y1], b: [x0, y0] },
  ];
}

/** Sheet primitives of one support (sheet mm, y up). */
function sheetPrimitives(item: ResolvedSupport): { primitives: Primitive[]; scale: number } {
  const stack = supportStack(item);
  const steelTop = item.assembly.restraint === 'hanger' ? item.bearing.steelLevelMm + STEEL_DEPTH_MM : item.bearing.steelLevelMm;
  const steelBottom = item.assembly.restraint === 'hanger' ? item.bearing.steelLevelMm : item.bearing.steelLevelMm - STEEL_DEPTH_MM;
  const low = Math.min(steelBottom, stack.pipe[0], stack.connector[0]);
  const high = Math.max(steelTop, stack.pipe[1], stack.connector[1]);
  const scale = SCALES.find((candidate) => (high - low) / candidate <= VIEW_HEIGHT) ?? (SCALES.at(-1) as number);
  const y = (z: number): number => 60 + (z - low) / scale;
  const radius = (item.pipe.odMm / 2 + item.pipe.insulationMm) / scale;
  const cl = y(item.pipe.point[2]);
  const out: Primitive[] = [...rect(10, 10, SHEET[0] - 10, SHEET[1] - 10)];
  for (const [centre, label] of [
    [100, 'SIDE VIEW'],
    [250, 'END VIEW'],
  ] as const) {
    const half = STEEL_HALF_LENGTH_MM / scale;
    appendAll(out, rect(centre - half, y(steelBottom), centre + half, y(steelTop)));
    out.push({ kind: 'line', a: [centre, y(stack.connector[0])], b: [centre, y(stack.connector[1])] });
    appendAll(out, rect(centre - radius - 2, y(stack.pipe[0]), centre + radius + 2, y(stack.pipe[1])));
    appendAll(out, rect(centre - radius - 2, y(stack.structure[0]), centre + radius + 2, y(stack.structure[1])));
    if (label === 'END VIEW') out.push({ kind: 'circle', c: [centre, cl], r: radius });
    else
      out.push(
        { kind: 'line', a: [centre - 60, cl + radius], b: [centre + 60, cl + radius] },
        { kind: 'line', a: [centre - 60, cl - radius], b: [centre + 60, cl - radius] },
      );
    out.push({ kind: 'line', a: [centre - 70, cl], b: [centre + 70, cl] }, { kind: 'text', at: [centre - 30, 30], size: 4, text: label });
  }
  const length = item.assembly.restraint === 'hanger' ? 'ROD' : 'LEG';
  out.push(
    { kind: 'text', at: [300, cl + 2], size: 3, text: `CL EL ${item.pipe.point[2] >= 0 ? '+' : ''}${n(item.pipe.point[2])}` },
    {
      kind: 'text',
      at: [300, y(item.bearing.steelLevelMm) + 2],
      size: 3,
      text: `${item.assembly.restraint === 'hanger' ? 'BOS' : 'TOS'} EL +${n(item.bearing.steelLevelMm)} ${item.bearing.profile} ${item.bearing.memberMark}`,
    },
    {
      kind: 'text',
      at: [300, (y(stack.connector[0]) + y(stack.connector[1])) / 2],
      size: 3,
      text: `${length} L = ${n(item.connectorLengthMm)}`,
    },
    {
      kind: 'text',
      at: [20, SHEET[1] - 25],
      size: 6,
      text: `SUPPORT ${item.support.mark}  ${item.assembly.id} (${item.assembly.restraint})  DN${item.pipe.dn} OD ${n(item.pipe.odMm)}  SCALE 1:${scale}`,
    },
  );
  item.parts.forEach((part, k) =>
    out.push({
      kind: 'text',
      at: [300, 40 - k * 6],
      size: 3,
      text: `${k + 1}  ${part.slot.role}  ${part.row.type}${part.row.diameter === undefined ? '' : ` ${part.row.diameter}`}  ${part.row.ratedLoadN} N  ${part.catalogId}`,
    }),
  );
  return { primitives: out, scale };
}

const escapeXml = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

function toSvg(primitives: readonly Primitive[], title: string): string {
  const flip = (value: number): string => n(SHEET[1] - value);
  const body = primitives.map((p) =>
    p.kind === 'line'
      ? `<line x1="${n(p.a[0])}" y1="${flip(p.a[1])}" x2="${n(p.b[0])}" y2="${flip(p.b[1])}"/>`
      : p.kind === 'circle'
        ? `<circle cx="${n(p.c[0])}" cy="${flip(p.c[1])}" r="${n(p.r)}"/>`
        : `<text x="${n(p.at[0])}" y="${flip(p.at[1])}" font-size="${n(p.size)}" stroke="none" fill="#000">${escapeXml(p.text)}</text>`,
  );
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SHEET[0]}mm" height="${SHEET[1]}mm" viewBox="0 0 ${SHEET[0]} ${SHEET[1]}"><title>${escapeXml(title)}</title><g fill="none" stroke="#000" stroke-width="0.25" font-family="monospace">${body.join('')}</g></svg>\n`;
}

function toDxf(primitives: readonly Primitive[]): string {
  const rows = ['0', 'SECTION', '2', 'ENTITIES'];
  for (const p of primitives) {
    if (p.kind === 'line') rows.push('0', 'LINE', '8', '0', '10', n(p.a[0]), '20', n(p.a[1]), '11', n(p.b[0]), '21', n(p.b[1]));
    else if (p.kind === 'circle') rows.push('0', 'CIRCLE', '8', '0', '10', n(p.c[0]), '20', n(p.c[1]), '40', n(p.r));
    else rows.push('0', 'TEXT', '8', '0', '10', n(p.at[0]), '20', n(p.at[1]), '40', n(p.size), '1', p.text);
  }
  rows.push('0', 'ENDSEC', '0', 'EOF');
  return `${rows.join('\n')}\n`;
}

/** The supports a request names: one support (id or mark), the supports of a line, or all. */
function selected(doc: CadDocument, supportId: string | undefined, line: string | undefined): PlacedSupport[] | string {
  const supports = getSupports(doc);
  const all = supports.supportOrder.map((id) => own(supports.supports, id) as PlacedSupport);
  if (supportId !== undefined) {
    const one = all.find((support) => support.id === supportId || support.mark === supportId);
    return one === undefined ? `no support ${supportId}` : [one];
  }
  if (line === undefined) return all;
  const runIds = new Set(runsOf(doc, line).map((run) => run.id));
  return runIds.size === 0 ? `no pipeline or run ${line}` : all.filter((support) => runIds.has(support.runId));
}

/**
 * @invariant read-only; one sheet per resolved support (unresolved ones are listed in skipped)
 * @failure unknown support / line -> HSP_SUPPORT_UNKNOWN / HSP_LINE_UNKNOWN
 */
export const exportSupportDrawing = defineCommand({
  name: 'export_support_drawing',
  description:
    'Support drawings: one A3 sheet per support (supportId = id or mark, or every support of a line, or all) with a side view and an end view of pipe, pipe part, rod / leg, structure part and steel, the centreline and steel elevations, the rod / leg length and a component table. ' +
    'format "svg" (default) or "dxf". data.sheets[] = { supportId, mark, filename, content, scale }; data.skipped[] = supports that no longer resolve.',
  annotations: { readOnly: true },
  params: z.object({
    confirmExportControlled,
    supportId: z.string().describe('Support id or mark.').optional(),
    line: z.string().describe('Line number, line id or run id.').optional(),
    format: z.enum(['svg', 'dxf']).describe('Sheet format; default svg.').optional(),
  }),
  run: (doc, { confirmExportControlled: confirmation, supportId, line, format = 'svg' }, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_support_drawing', 'sheet', confirmation, ctx);
    if (refused !== null) return refused;
    const chosen = selected(doc, supportId, line);
    if (typeof chosen === 'string')
      return refuse(
        doc,
        'export_support_drawing',
        supportId === undefined ? 'HSP_LINE_UNKNOWN' : 'HSP_SUPPORT_UNKNOWN',
        chosen,
        [],
        [supportId === undefined ? 'line' : 'supportId'],
      );
    const bars = collectSteelBars(doc);
    const sheets: Record<string, unknown>[] = [];
    const skipped: Record<string, unknown>[] = [];
    for (const support of chosen) {
      const item = resolveSupport(doc, support, bars);
      if (!item.ok) {
        skipped.push({ supportId: support.id, mark: support.mark, code: item.code, reason: item.reason });
        continue;
      }
      const { primitives, scale } = sheetPrimitives(item);
      const title = `Support ${support.mark}`;
      sheets.push({
        supportId: support.id,
        mark: support.mark,
        filename: `${support.mark}.${format}`,
        scale,
        content: format === 'svg' ? toSvg(primitives, title) : toDxf(primitives),
      });
    }
    return report(
      doc,
      `export_support_drawing: ${sheets.length} sheet(s) (${format})${skipped.length === 0 ? '' : `; skipped ${skipped.length} unresolved support(s)`}.`,
      { format, sheets, skipped },
    );
  },
});
