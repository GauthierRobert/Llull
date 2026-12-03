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
import { analyseDesigned } from './designed/analysis';
import { designedSheet } from './designed/drawing';
import { resolveDesigned } from './designed/resolve';
import { getSupports, type DesignedSupport, type PlacedSupport, type PlacedTrapeze } from './model';
import { runsOf } from './pipeData';
import { SCALES, SHEET, VIEW_HEIGHT, n, rect, toDxf, toSvg, type Primitive } from './sheet';
import { resolveSupport, type ResolvedSupport } from './resolve';
import { tributarySpans } from './loads';
import { resolveTrapeze } from './resolveTrapeze';
import { analyseTrapeze } from './trapezeAnalysis';
import { trapezeSheet } from './trapezeDrawing';

/** Display: steel drawn this deep / wide when the section is unknown, and the drawn steel length either side, model mm. */
const STEEL_DEPTH_MM = 300;
const STEEL_HALF_LENGTH_MM = 400;

/** Sheet primitives of one support (sheet mm, y up). */
function sheetPrimitives(item: ResolvedSupport): { primitives: Primitive[]; scale: number } {
  const stack = supportStack(item);
  const depth = item.bearing.memberId === undefined ? 0 : STEEL_DEPTH_MM;
  const steelTop = item.assembly.restraint === 'hanger' ? item.bearing.steelLevelMm + depth : item.bearing.steelLevelMm;
  const steelBottom = item.assembly.restraint === 'hanger' ? item.bearing.steelLevelMm : item.bearing.steelLevelMm - depth;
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
      text: `${item.bearing.memberId === undefined ? 'REF' : item.assembly.restraint === 'hanger' ? 'BOS' : 'TOS'} EL +${n(item.bearing.steelLevelMm)} ${item.bearing.label}`,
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

/** The supports and trapezes a request names: one (id or mark), those of a line, or all. */
function selected(
  doc: CadDocument,
  supportId: string | undefined,
  line: string | undefined,
): { supports: PlacedSupport[]; trapezes: PlacedTrapeze[]; designed: DesignedSupport[] } | string {
  const slice = getSupports(doc);
  const supports = slice.supportOrder.map((id) => own(slice.supports, id) as PlacedSupport);
  const trapezes = slice.trapezeOrder.map((id) => own(slice.trapezes, id) as PlacedTrapeze);
  const designed = slice.designedOrder.map((id) => own(slice.designed, id) as DesignedSupport);
  if (supportId !== undefined) {
    const one = supports.find((support) => support.id === supportId || support.mark === supportId);
    const trapeze = trapezes.find((item) => item.id === supportId || item.mark === supportId);
    const frame = designed.find((item) => item.id === supportId || item.mark === supportId);
    if (one === undefined && trapeze === undefined && frame === undefined) return `no support ${supportId}`;
    return {
      supports: one === undefined ? [] : [one],
      trapezes: trapeze === undefined ? [] : [trapeze],
      designed: frame === undefined ? [] : [frame],
    };
  }
  if (line === undefined) return { supports, trapezes, designed };
  const runIds = new Set(runsOf(doc, line).map((run) => run.id));
  if (runIds.size === 0) return `no pipeline or run ${line}`;
  return {
    supports: supports.filter((support) => runIds.has(support.runId)),
    trapezes: trapezes.filter((item) => item.services.some((service) => runIds.has(service.runId))),
    designed: designed.filter((item) => runIds.has(item.runId)),
  };
}

/**
 * @invariant read-only; one sheet per resolved support or trapeze (unresolved ones are listed in skipped)
 * @failure unknown support / line -> HSP_SUPPORT_UNKNOWN / HSP_LINE_UNKNOWN
 */
export const exportSupportDrawing = defineCommand({
  name: 'export_support_drawing',
  description:
    'Support drawings: one A3 sheet per support (supportId = id or mark, or every support of a line, or all) with a side view and an end view of pipe, pipe part, rod / leg, structure part and steel (or the reference plane), the centreline and steel elevations, the rod / leg length and a component table; a trapeze gets a front view across its strut (strut, rods / posts, pipes at their stations, rod lengths, reactions, M, stress). ' +
    'format "svg" (default) or "dxf". data.sheets[] = { supportId, mark, filename, content, scale }; data.skipped[] = supports that no longer resolve.',
  annotations: { readOnly: true },
  params: z.object({
    confirmExportControlled,
    supportId: z.string().describe('Support id or mark.').optional(),
    line: z.string().describe('Line number, line id or run id.').optional(),
    format: z.enum(['svg', 'dxf']).describe('Sheet format; default svg.').optional(),
    contents: z
      .union([z.enum(['empty', 'water']), z.object({ densityKgM3: z.number().describe('Contents density, kg/m3.') })])
      .describe('Pipe contents for the trapeze loads (default "water"): "empty", "water" or { densityKgM3 }.')
      .optional(),
    insulationDensityKgM3: z.number().describe('Insulation density, kg/m3 (trapezes on insulated lines).').optional(),
  }),
  run: (
    doc,
    { confirmExportControlled: confirmation, supportId, line, format = 'svg', contents = 'water', insulationDensityKgM3 },
    ctx,
  ): CommandResult => {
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
    const sheetOf = (id: string, mark: string, built: { primitives: Primitive[]; scale: number }): void => {
      sheets.push({
        supportId: id,
        mark,
        filename: `${mark}.${format}`,
        scale: built.scale,
        content: format === 'svg' ? toSvg(built.primitives, `Support ${mark}`) : toDxf(built.primitives),
      });
    };
    for (const support of chosen.supports) {
      const item = resolveSupport(doc, support, bars);
      if (item.ok) sheetOf(support.id, support.mark, sheetPrimitives(item));
      else skipped.push({ supportId: support.id, mark: support.mark, code: item.code, reason: item.reason });
    }
    const spans = chosen.trapezes.length + chosen.designed.length === 0 ? new Map<string, number>() : tributarySpans(doc);
    for (const designed of chosen.designed) {
      const item = resolveDesigned(doc, designed);
      if (item.ok)
        sheetOf(
          designed.id,
          designed.mark,
          designedSheet(item, analyseDesigned(item, spans, { source: 'weight', contents, insulationDensityKgM3 })),
        );
      else skipped.push({ supportId: designed.id, mark: designed.mark, code: item.code, reason: item.reason });
    }
    for (const trapeze of chosen.trapezes) {
      const item = resolveTrapeze(doc, trapeze, bars);
      if (item.ok)
        sheetOf(
          trapeze.id,
          trapeze.mark,
          trapezeSheet(item, analyseTrapeze(doc, item, spans, { source: 'weight', contents, insulationDensityKgM3 })),
        );
      else skipped.push({ supportId: trapeze.id, mark: trapeze.mark, code: item.code, reason: item.reason });
    }
    return report(
      doc,
      `export_support_drawing: ${sheets.length} sheet(s) (${format})${skipped.length === 0 ? '' : `; skipped ${skipped.length} unresolved support(s)`}.`,
      { format, sheets, skipped },
    );
  },
});
