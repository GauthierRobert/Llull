/** `support_loads`, `check_supports` and `support_bom` (FR-S3P-12 / 13): tributary or recorded loads, component capacity, and the bill of materials per support. */

import { own } from '../shared/own';
import { maxOf } from '@lib/arrayExtrema';
import { defineCommand, z } from '@core/commands/schema';
import type { CadDocument } from '@core/model/types';
import type { CommandResult } from '@core/commands/types';
import { report } from '@core/commands/noop';
import { collectSteelBars } from '../../industrial/steelDesign/steelMemberBars';
import { refuse } from './codes';
import { getSupports, type PlacedSupport } from './model';
import { runsOf } from './pipeData';
import { resolveSupport, type ResolvedSupport, type UnresolvedSupport } from './resolve';
import { stressLoad, tributarySpans, weightLoad, type Contents, type SupportLoad } from './loads';

const contentsSchema = z
  .union([z.enum(['empty', 'water']), z.object({ densityKgM3: z.number().describe('Contents density, kg/m3.') })])
  .describe('Pipe contents: "empty", "water" (998.2 kg/m3, hydrotest) or { densityKgM3 }.');

/** Supports of `line` (all when undefined), resolved, in placement order. */
function supportsOf(doc: CadDocument, line: string | undefined): (ResolvedSupport | UnresolvedSupport)[] | null {
  const supports = getSupports(doc);
  const runIds = line === undefined ? null : new Set(runsOf(doc, line).map((run) => run.id));
  if (runIds !== null && runIds.size === 0) return null;
  const bars = collectSteelBars(doc);
  return supports.supportOrder
    .map((id) => own(supports.supports, id) as PlacedSupport)
    .filter((support) => runIds === null || runIds.has(support.runId))
    .map((support) => resolveSupport(doc, support, bars));
}

interface LoadOptions {
  readonly source: 'weight' | 'stress';
  readonly contents: Contents;
  readonly insulationDensityKgM3?: number | undefined;
  readonly modelId?: string | undefined;
  readonly caseName?: string | undefined;
  readonly stressSupportIds?: Readonly<Record<string, string>> | undefined;
}

function loadOf(doc: CadDocument, resolved: ResolvedSupport, spans: Map<string, number>, options: LoadOptions): SupportLoad {
  const span = spans.get(resolved.support.id) ?? 0;
  if (options.source === 'weight') return weightLoad(resolved, span, options.contents, options.insulationDensityKgM3);
  const mapped = options.stressSupportIds?.[resolved.support.id] ?? options.stressSupportIds?.[resolved.support.mark];
  return stressLoad(doc, resolved, span, options.modelId as string, mapped, options.caseName);
}

/**
 * @invariant read-only; loads follow the current supports, pipes and steel; an insulated line without insulation density has no load (noted), never a guessed one
 * @failure unknown line -> HSP_LINE_UNKNOWN; source weight without contents or source stress without modelId -> HSP_LOAD_INPUT
 */
export const supportLoads = defineCommand({
  name: 'support_loads',
  description:
    'Loads on the placed supports of a line (or all): source "weight" = (pipe steel + contents + insulation) per m x tributary length (half the distance to each neighbouring support; run ends count as supports) x g; ' +
    'source "stress" = the vertical reaction recorded by record_pipe_stress_results of modelId (stressSupportIds maps support id / mark -> stress-model support id; case optional, else the largest). ' +
    'Trunnion components (leverMm) add the moment F x lever. data.supports[] = { id, mark, spanM, loadN, steelKgPerM, contentsKgPerM, insulationKgPerM, momentNm? }.',
  annotations: { readOnly: true },
  params: z.object({
    line: z.string().describe('Line number, line id or run id (default every support).').optional(),
    source: z.enum(['weight', 'stress']).describe('Load source.'),
    contents: contentsSchema
      .describe('Pipe contents for source weight (required there): "empty", "water" (998.2 kg/m3) or { densityKgM3 }.')
      .optional(),
    insulationDensityKgM3: z.number().describe('Insulation density, kg/m3 (needed for insulated lines).').optional(),
    modelId: z.string().describe('Stress model id (source stress).').optional(),
    case: z.string().describe('Stress load case name (source stress; default the largest reaction).').optional(),
    stressSupportIds: z
      .record(z.string(), z.string())
      .describe('Support id or mark -> stress model support id (source stress).')
      .optional(),
  }),
  run: (doc, params): CommandResult => {
    if (params.source === 'weight' && params.contents === undefined)
      return refuse(
        doc,
        'support_loads',
        'HSP_LOAD_INPUT',
        'source weight needs contents (empty, water or { densityKgM3 })',
        [],
        ['contents'],
      );
    if (params.source === 'stress' && params.modelId === undefined)
      return refuse(doc, 'support_loads', 'HSP_LOAD_INPUT', 'source stress needs modelId', [], ['modelId']);
    const list = supportsOf(doc, params.line);
    if (list === null) return refuse(doc, 'support_loads', 'HSP_LINE_UNKNOWN', `no pipeline or run ${params.line ?? ''}`, [], ['line']);
    const spans = tributarySpans(doc);
    const options: LoadOptions = {
      source: params.source,
      contents: params.contents === undefined ? 'empty' : params.contents,
      insulationDensityKgM3: params.insulationDensityKgM3,
      modelId: params.modelId,
      caseName: params.case,
      stressSupportIds: params.stressSupportIds,
    };
    const rows = list.map((item) => {
      if (!item.ok) return { id: item.support.id, mark: item.support.mark, loadN: null, note: `${item.code}: ${item.reason}` };
      const load = loadOf(doc, item, spans, options);
      return {
        id: item.support.id,
        mark: item.support.mark,
        runId: item.support.runId,
        alongMm: item.support.alongMm,
        spanM: load.spanM,
        loadN: load.loadN,
        ...load.mass,
        ...(load.momentNm === undefined ? {} : { momentNm: load.momentNm }),
        ...(load.note === undefined ? {} : { note: load.note }),
      };
    });
    const known = rows.filter((row) => row.loadN !== null);
    return report(
      doc,
      `support_loads (${params.source}${params.source === 'weight' ? `, contents ${typeof options.contents === 'string' ? options.contents : `${options.contents.densityKgM3} kg/m3`}` : ''}): ${rows.length} support(s), ${known.map((row) => `${row.mark} ${(row.loadN as number).toFixed(2)} N`).join(', ') || 'no load'}${known.length < rows.length ? `; ${rows.length - known.length} without a load` : ''}.`,
      { source: params.source, supports: rows },
    );
  },
});

/**
 * @invariant read-only; utilisation = load / rated load per component; ratings without source are reported, not trusted; loads at the given contents (default water: the hydrotest weight)
 * @failure unknown line -> HSP_LINE_UNKNOWN
 */
export const checkSupports = defineCommand({
  name: 'check_supports',
  description:
    'Check the placed supports: HSP_OVERLOADED (weight load / rated load of a component > 1), HSP_UNVERIFIED_RATING (a catalogue row without source), HSP_NO_STEEL / HSP_NO_COMPONENT_FOR_SIZE / HSP_NO_RULE_MATCH / HSP_ASSEMBLY_UNKNOWN / HSP_LINE_UNKNOWN (a support that no longer resolves after an edit), HSP_LOAD_UNKNOWN (insulated line without insulation density). ' +
    'Loads at contents (default "water", the hydrotest weight). data = { findings: [{ code, severity, message, ids, detail }], supports: [{ id, mark, loadN, utilisation, governing }], counts: { total, byCode } }.',
  annotations: { readOnly: true },
  params: z.object({
    line: z.string().describe('Line number, line id or run id (default every support).').optional(),
    contents: contentsSchema.optional(),
    insulationDensityKgM3: z.number().describe('Insulation density, kg/m3.').optional(),
  }),
  run: (doc, params): CommandResult => {
    const list = supportsOf(doc, params.line);
    if (list === null) return refuse(doc, 'check_supports', 'HSP_LINE_UNKNOWN', `no pipeline or run ${params.line ?? ''}`, [], ['line']);
    const spans = tributarySpans(doc);
    const findings: Record<string, unknown>[] = [];
    const rows: Record<string, unknown>[] = [];
    const options: LoadOptions = {
      source: 'weight',
      contents: params.contents ?? 'water',
      insulationDensityKgM3: params.insulationDensityKgM3,
    };
    for (const item of list) {
      if (!item.ok) {
        findings.push({
          code: item.code,
          severity: 'error',
          message: `${item.support.mark}: ${item.reason}`,
          ids: [item.support.id],
          detail: {},
        });
        continue;
      }
      const load = loadOf(doc, item, spans, options);
      for (const part of item.parts.filter((candidate) => candidate.row.source === undefined))
        findings.push({
          code: 'HSP_UNVERIFIED_RATING',
          severity: 'warning',
          message: `${item.support.mark}: ${part.row.type} rating has no source`,
          ids: [item.support.id],
          detail: { component: part.row.type, catalogId: part.catalogId },
        });
      if (load.loadN === null) {
        findings.push({
          code: 'HSP_LOAD_UNKNOWN',
          severity: 'warning',
          message: `${item.support.mark}: ${load.note ?? 'no load'}`,
          ids: [item.support.id],
          detail: {},
        });
        continue;
      }
      const ratios = item.parts.map((part) => ({ type: part.row.type, utilisation: (load.loadN as number) / part.row.ratedLoadN }));
      const governing = ratios.reduce((best, ratio) => (ratio.utilisation > best.utilisation ? ratio : best));
      rows.push({
        id: item.support.id,
        mark: item.support.mark,
        loadN: load.loadN,
        utilisation: governing.utilisation,
        governing: governing.type,
        components: ratios,
      });
      for (const ratio of ratios.filter((candidate) => candidate.utilisation > 1))
        findings.push({
          code: 'HSP_OVERLOADED',
          severity: 'error',
          message: `${item.support.mark}: ${ratio.type} at ${ratio.utilisation.toFixed(4)} of its rated load`,
          ids: [item.support.id],
          detail: ratio,
        });
    }
    const byCode: Record<string, number> = {};
    for (const finding of findings) byCode[finding['code'] as string] = (byCode[finding['code'] as string] ?? 0) + 1;
    return report(
      doc,
      findings.length === 0
        ? `check_supports: ${rows.length} support(s), no findings; highest utilisation ${maxOf([0, ...rows.map((row) => row['utilisation'] as number)]).toFixed(4)}.`
        : `check_supports: ${findings.length} finding(s): ${Object.entries(byCode)
            .map(([code, count]) => `${code} x${count}`)
            .join(', ')}.`,
      { findings, supports: rows, counts: { total: findings.length, byCode } },
    );
  },
});

/**
 * @invariant read-only; one row per component slot; the connector carries its cut length (rod / leg)
 * @failure unknown line -> HSP_LINE_UNKNOWN
 */
export const supportBom = defineCommand({
  name: 'support_bom',
  description:
    'Bill of materials of the placed supports of a line (or all): data.rows[] = { id, mark, assemblyId, components (count), items: [{ role, type, diameter?, catalogId, quantity, lengthMm? }] } and data.totals[] by component type (count, rod / leg length).',
  annotations: { readOnly: true },
  params: z.object({ line: z.string().describe('Line number, line id or run id (default every support).').optional() }),
  run: (doc, { line }): CommandResult => {
    const list = supportsOf(doc, line);
    if (list === null) return refuse(doc, 'support_bom', 'HSP_LINE_UNKNOWN', `no pipeline or run ${line ?? ''}`, [], ['line']);
    const totals = new Map<string, { count: number; lengthMm: number }>();
    const rows = list.flatMap((item) => {
      if (!item.ok) return [];
      const items = item.parts.map((part) => ({
        role: part.slot.role,
        type: part.row.type,
        ...(part.row.diameter === undefined ? {} : { diameter: part.row.diameter }),
        catalogId: part.catalogId,
        quantity: 1,
        ...(part.slot.role === 'connector' ? { lengthMm: item.connectorLengthMm } : {}),
      }));
      for (const entry of items) {
        const key = `${entry.type}${'diameter' in entry ? ` ${String(entry.diameter)}` : ''}`;
        const total = totals.get(key) ?? { count: 0, lengthMm: 0 };
        totals.set(key, { count: total.count + 1, lengthMm: total.lengthMm + (entry.lengthMm === undefined ? 0 : entry.lengthMm) });
      }
      return [{ id: item.support.id, mark: item.support.mark, assemblyId: item.assembly.id, components: items.length, items }];
    });
    const totalRows = [...totals].map(([component, total]) => ({ component, ...total }));
    return report(
      doc,
      `support_bom: ${rows.length} support(s), ${totalRows.reduce((sum, row) => sum + row.count, 0)} component(s): ${totalRows.map((row) => `${row.count} x ${row.component}`).join(', ')}.`,
      { rows, totals: totalRows },
    );
  },
});
