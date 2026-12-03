/** The designed-support share of `support_loads`, `check_supports`, `support_bom` and `export_support_drawing`: resolve what a request names, analyse and shape the rows. */

import { appendAll } from '@lib/appendAll';
import { own } from '../../shared/own';
import type { CadDocument } from '@core/model/types';
import type { LoadOptions } from '../loads';
import { getSupports, type DesignedSupport } from '../model';
import { runsOf } from '../pipeData';
import { analyseDesigned, designedFindings, designedRow, unresolvedRow, type DesignedFinding } from './analysis';
import { resolveDesigned, type ResolvedDesigned, type UnresolvedDesigned } from './resolve';

/** Designed supports of `line` (all when undefined), resolved, in placement order. */
export function designedOf(doc: CadDocument, line: string | undefined): Array<ResolvedDesigned | UnresolvedDesigned> {
  const supports = getSupports(doc);
  const runIds = line === undefined ? null : new Set(runsOf(doc, line).map((run) => run.id));
  return supports.designedOrder
    .map((id) => own(supports.designed, id) as DesignedSupport)
    .filter((designed) => runIds === null || runIds.has(designed.runId))
    .map((designed) => resolveDesigned(doc, designed));
}

export const designedLoadRows = (
  list: readonly (ResolvedDesigned | UnresolvedDesigned)[],
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
): Record<string, unknown>[] =>
  list.map((item) => (item.ok ? designedRow(item, analyseDesigned(item, spans, options)) : unresolvedRow(item)));

export function checkDesigned(
  list: readonly (ResolvedDesigned | UnresolvedDesigned)[],
  spans: ReadonlyMap<string, number>,
  options: LoadOptions,
  deflectionLimit: number,
): { findings: DesignedFinding[]; rows: Record<string, unknown>[] } {
  const findings: DesignedFinding[] = [];
  const rows: Record<string, unknown>[] = [];
  for (const item of list) {
    if (!item.ok) {
      findings.push({
        code: item.code,
        severity: 'error',
        message: `${item.designed.mark}: ${item.reason}`,
        ids: [item.designed.id],
        detail: {},
      });
      continue;
    }
    const analysis = analyseDesigned(item, spans, options);
    appendAll(findings, designedFindings(item, analysis, deflectionLimit));
    if (analysis.loadN !== null) rows.push(designedRow(item, analysis));
  }
  return { findings, rows };
}

/** One BOM row per designed support: every steel member with its cut length and mass (weightKgPerM of the section row when it has one). */
export function designedBomRows(
  list: readonly (ResolvedDesigned | UnresolvedDesigned)[],
): Array<{
  id: string;
  mark: string;
  type: 'designed';
  frame: string;
  section: string;
  components: number;
  totalMassKg: number | null;
  items: Array<Record<string, unknown>>;
}> {
  return list.flatMap((item) => {
    if (!item.ok) return [];
    const perM = item.section.row.weightKgPerM;
    const items = item.members.map((member) => ({
      role: 'steel_member',
      name: member.name,
      member: member.role,
      type: item.section.row.type,
      catalogId: item.section.catalogId,
      quantity: 1,
      lengthMm: member.lengthMm,
      ...(perM === undefined ? {} : { massKg: (perM * member.lengthMm) / 1000 }),
    }));
    return [
      {
        id: item.designed.id,
        mark: item.designed.mark,
        type: 'designed' as const,
        frame: item.designed.frame,
        section: item.designed.section,
        components: items.length,
        totalMassKg: perM === undefined ? null : items.reduce((sum, entry) => sum + ('massKg' in entry ? entry.massKg : 0), 0),
        items,
      },
    ];
  });
}
