/** The trapeze share of `support_loads`, `check_supports` and `support_bom`: resolve the trapezes a request names, analyse them and shape the rows. */

import { appendAll } from '@lib/appendAll';
import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { type LoadOptions } from './loads';
import { getSupports, type PlacedTrapeze } from './model';
import { runsOf } from './pipeData';
import { resolveTrapeze, type ResolvedTrapeze, type UnresolvedTrapeze } from './resolveTrapeze';
import { analyseTrapeze, trapezeFindings, trapezeRow, type TrapezeAnalysis, type TrapezeFinding } from './trapezeAnalysis';

/** Trapezes of `line` (all when undefined: those with a service on one of its runs), resolved, in placement order. */
export function trapezesOf(doc: CadDocument, line: string | undefined): Array<ResolvedTrapeze | UnresolvedTrapeze> {
  const supports = getSupports(doc);
  const runIds = line === undefined ? null : new Set(runsOf(doc, line).map((run) => run.id));
  const bars = supports.trapezeOrder.length === 0 ? [] : collectSteelBars(doc);
  return supports.trapezeOrder
    .map((id) => own(supports.trapezes, id) as PlacedTrapeze)
    .filter((trapeze) => runIds === null || trapeze.services.some((service) => runIds.has(service.runId)))
    .map((trapeze) => resolveTrapeze(doc, trapeze, bars));
}

/** The `support_loads` rows of the trapezes: per service load, station and tributary span, the statics when every load is known. */
export function trapezeLoadRows(
  doc: CadDocument,
  list: readonly (ResolvedTrapeze | UnresolvedTrapeze)[],
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
): Record<string, unknown>[] {
  return list.map((item) =>
    item.ok
      ? trapezeRow(item, analyseTrapeze(doc, item, spans, options))
      : { id: item.trapeze.id, mark: item.trapeze.mark, type: 'trapeze', loadN: null, note: `${item.code}: ${item.reason}` },
  );
}

/** Findings and `supports` rows of the trapezes for `check_supports`. */
export function checkTrapezes(
  doc: CadDocument,
  list: readonly (ResolvedTrapeze | UnresolvedTrapeze)[],
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
  deflectionLimit: number,
): { findings: TrapezeFinding[]; rows: Record<string, unknown>[] } {
  const findings: TrapezeFinding[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const item of list) {
    if (!item.ok) {
      findings.push({
        code: item.code,
        severity: 'error',
        message: `${item.trapeze.mark}: ${item.reason}`,
        ids: [item.trapeze.id],
        detail: {},
      });
      continue;
    }
    const analysis = analyseTrapeze(doc, item, spans, options);
    appendAll(findings, trapezeFindings(item, analysis, deflectionLimit));
    if (analysis.complete) rows.push(trapezeRow(item, analysis));
  }
  return { findings, rows };
}

/** Strut cut length, mm: the span plus the overhang at each end (0 unless `overhangMm` was given). */
export const strutCutMm = (trapeze: PlacedTrapeze): number =>
  trapeze.spanMm + 2 * (trapeze.overhangMm === undefined ? 0 : trapeze.overhangMm);

/** The `support_bom` rows of the trapezes: the strut (its span as length), the two rods / posts with their cut lengths and the structure parts. */
export function trapezeBomRows(
  doc: CadDocument,
  list: readonly (ResolvedTrapeze | UnresolvedTrapeze)[],
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
): Array<{
  id: string;
  mark: string;
  type: 'trapeze';
  strut: string;
  strutCutLengthMm: number;
  components: number;
  items: Array<Record<string, unknown>>;
}> {
  return list.flatMap((item) => {
    if (!item.ok) return [];
    const analysis: TrapezeAnalysis = analyseTrapeze(doc, item, spans, options);
    const connector = analysis.connector ?? undefined;
    const items: Array<Record<string, unknown>> = [
      { role: 'strut', type: item.strut.row.type, catalogId: item.strut.catalogId, quantity: 1, lengthMm: strutCutMm(item.trapeze) },
      ...item.rods.flatMap((rod) => [
        {
          role: 'connector',
          type: connector?.row.type ?? item.trapeze.connectorType ?? (item.trapeze.mounting === 'hung' ? 'rod' : 'post'),
          ...(connector?.row.diameter === undefined ? {} : { diameter: connector.row.diameter }),
          catalogId: connector?.catalogId ?? null,
          quantity: 1,
          lengthMm: rod.lengthMm,
        },
        ...(item.structure === undefined
          ? []
          : [{ role: 'structure', type: item.structure.row.type, catalogId: item.structure.catalogId, quantity: 1 }]),
      ]),
    ];
    return [
      {
        id: item.trapeze.id,
        mark: item.trapeze.mark,
        type: 'trapeze' as const,
        strut: item.trapeze.strut,
        strutCutLengthMm: strutCutMm(item.trapeze),
        components: items.length,
        items,
      },
    ];
  });
}
