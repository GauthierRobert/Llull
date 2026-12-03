/** check_process: springback and radius findings of a sheet part's bends (PHY-16 FR-PRC-14..17, §4). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import {
  isMaterialFailure,
  poissonSchema,
  resolveMaterial,
  sheetMaterialSchema,
  sheetMaterialSpec,
  stressStateSchema,
} from './bendMaterial';
import { prcRemediation, refusePrc } from './codes';
import { isBendsRefusal, sheetBendsOf } from './sheetBends';
import { materialEcho } from './springbackCommand';
import { geometryProblem, methodOf, provenanceOf, reviewReasonOf, springbackRow } from './springbackRows';

interface Finding {
  readonly code: string;
  readonly severity: 'fail' | 'warn' | 'info';
  readonly ids: readonly string[];
  readonly message: string;
  readonly value?: number;
  readonly limit?: number;
  readonly unit?: string;
  readonly source?: string;
  readonly relayed?: true;
  readonly remediation: string;
}

/** The 07 findings PHY-16 relays unchanged (the radius table rules); check_sheet_metal stays the owner of every other rule. */
const RELAYED = ['FTR_BEND_RADIUS_BELOW_MIN', 'FTR_BEND_RADIUS_NO_TABLE_ROW'];

const finding = (
  code: string,
  severity: Finding['severity'],
  ids: readonly string[],
  message: string,
  extra: Partial<Finding> = {},
): Finding => ({ code, severity, ids, message, ...extra, remediation: prcRemediation(code) });

function relayedFindings(doc: Parameters<typeof execute>[0], ctx: Parameters<typeof execute>[3], id: string): Finding[] {
  const result = execute(doc, 'check_sheet_metal', { id }, ctx);
  const data: unknown = result.data;
  if (result.rejected === true || !isRecord(data) || !Array.isArray(data['findings']))
    return [
      finding(
        'PRC_RELAY_FAILED',
        'warn',
        [id],
        `check_sheet_metal could not be evaluated (${result.error?.code ?? 'no findings in its answer'}): the 07 radius rules were not checked`,
      ),
    ];
  const relayed: Finding[] = [];
  for (const raw of data['findings'] as unknown[]) {
    if (!isRecord(raw) || typeof raw['code'] !== 'string' || !RELAYED.includes(raw['code'])) continue;
    const severity = raw['severity'] === 'fail' || raw['severity'] === 'info' ? raw['severity'] : 'warn';
    relayed.push({
      code: raw['code'],
      severity,
      ids: Array.isArray(raw['ids']) ? raw['ids'].filter((entry): entry is string => typeof entry === 'string') : [id],
      message: `relayed from check_sheet_metal: ${raw['code']}`,
      ...(typeof raw['value'] === 'number' ? { value: raw['value'] } : {}),
      ...(typeof raw['limit'] === 'number' ? { limit: raw['limit'] } : {}),
      ...(typeof raw['unit'] === 'string' ? { unit: raw['unit'] } : {}),
      ...(typeof raw['source'] === 'string' ? { source: raw['source'] } : {}),
      relayed: true,
      remediation: typeof raw['remediation'] === 'string' ? raw['remediation'] : 'see check_sheet_metal',
    });
  }
  return relayed;
}

/**
 * @affects none; data = { partId, status, findings[] { code, severity, ids, message, value?, limit?, unit?, source?, relayed?, remediation }, rows[] (springback of each
 *   bend at its inside radius), thickness, inputs, method, unverified, reviewRequired, provenance }
 * @invariant bends are read only through execute('flat_pattern'); 07 radius findings are relayed through execute('check_sheet_metal') unchanged; no springback
 *   threshold is ever defaulted (PRC_THRESHOLD_UNSET warning); unverified material values always raise PRC_MATERIAL_UNVERIFIED; the part is never modified
 * @failure unknown / non-sheet part / no bends / malformed flat_pattern answer -> PRC_NO_BENDS; 07 plugin missing -> PRC_SHEET_METAL_UNAVAILABLE; material errors ->
 *   PRC_MATERIAL_INPUT_MISSING / PRC_UNIT_INVALID / PRC_POISSON_MISSING; bad thickness or one disagreeing with the 07 rule -> PRC_GEOMETRY_INVALID (refusals, unchanged doc; findings are never refusals)
 */
export const checkProcess = defineCommand({
  name: 'check_process',
  description:
    'Process check of a sheet-metal part: for every bend (read through flat_pattern) it predicts the springback with the model of springback_calc at the bend inside radius and ' +
    'reports findings: PRC_BEND_ELASTIC (warn: R_i >= E T/(2Y), the bend does not yield and springs fully back), PRC_SPRINGBACK_LARGE (warn: springback above the springbackThreshold you give), ' +
    'PRC_THRESHOLD_UNSET (warn: no threshold given, there is no default), PRC_MATERIAL_UNVERIFIED (warn: a record value is unverified), PRC_BEND_OUTSIDE_MODEL (warn: a hem or sharp bend gets no row), PRC_RELAY_FAILED (warn: check_sheet_metal could not run), and the 07 radius findings FTR_BEND_RADIUS_BELOW_MIN / ' +
    'FTR_BEND_RADIUS_NO_TABLE_ROW relayed from check_sheet_metal. Read-only; problems are findings, the call succeeds. material = E and yield with unit and source (or recordId + yieldProperty), ' +
    'thickness_mm optional (defaults to the 07 rule thickness). Returns data { status pass | warn | fail, findings[], rows[] }. Computed by llull, not approved: review required. ' +
    'Next: springback_compensation for tool values, check_sheet_metal for the other design rules.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    id: z.string().describe('Sheet-metal part id (add_sheet_metal_base).'),
    material: sheetMaterialSchema.describe(
      'Sheet thickness, E and the yield of the bent condition (explicit with sources, or a material record).',
    ),
    nu: poissonSchema.optional(),
    stressState: stressStateSchema,
    springbackThreshold: z
      .object({
        deg: z.number().describe('Largest acceptable springback of a bend, degrees, > 0.'),
        source: z.string().describe('The company rule or drawing note this limit comes from. Mandatory, never blank.'),
      })
      .optional()
      .describe('Explicit springback limit. Without it PRC_THRESHOLD_UNSET is reported and no bend is judged large.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const command = 'check_process';
    const sheet = sheetBendsOf(doc, ctx, command, params.id);
    if (isBendsRefusal(sheet)) return sheet;
    const given = params.material.thickness_mm;
    const thickness = given ?? sheet.thickness;
    if (sheet.thickness !== null && given !== undefined && Math.abs(given - sheet.thickness) > 1e-9 * sheet.thickness)
      return refusePrc(
        doc,
        command,
        'PRC_GEOMETRY_INVALID',
        `thickness_mm ${given} disagrees with the sheet rule thickness ${sheet.thickness} mm`,
        [params.id],
        ['material.thickness_mm'],
      );
    const thicknessProblem = thickness === null ? null : geometryProblem({ thickness, insideRadius: 1, angleDeg: 1 });
    if (thickness === null || thicknessProblem !== null)
      return refusePrc(
        doc,
        command,
        'PRC_GEOMETRY_INVALID',
        thicknessProblem?.message ?? 'thickness_mm is required',
        [params.id],
        ['material.thickness_mm'],
      );
    const threshold = params.springbackThreshold;
    if (threshold !== undefined && (!(threshold.deg > 0) || threshold.source.trim() === ''))
      return refusePrc(
        doc,
        command,
        'PRC_GEOMETRY_INVALID',
        'springbackThreshold needs deg > 0 and a source',
        [params.id],
        ['springbackThreshold'],
      );
    const spec = sheetMaterialSpec(params.material, params.nu);
    if ('path' in spec) return refusePrc(doc, command, spec.code, spec.message, [params.id], [spec.path]);
    const material = resolveMaterial(doc, ctx, spec, params.stressState);
    if (isMaterialFailure(material)) return refusePrc(doc, command, material.code, material.message, [params.id], [material.path]);
    const rows = sheet.bends.map((bend) =>
      springbackRow({ thickness, insideRadius: bend.insideRadius, angleDeg: bend.angleDeg }, material, bend.id),
    );
    const findings: Finding[] = sheet.outside.map((bend) =>
      finding(
        'PRC_BEND_OUTSIDE_MODEL',
        'warn',
        [params.id, bend.id],
        `${bend.reason === 'hem' ? 'hem' : 'sharp bend'}: pure-bending springback not applicable, no row computed`,
      ),
    );
    for (const row of rows) {
      const ids = [params.id, row.bendId ?? ''];
      if (row.regime === 'elastic')
        findings.push(
          finding(
            'PRC_BEND_ELASTIC',
            'warn',
            ids,
            `R_i ${row.insideRadius} mm >= E T/(2Y) = ${row.elasticLimitRadius} mm: the bend does not yield`,
            { value: row.insideRadius, limit: row.elasticLimitRadius, unit: 'mm' },
          ),
        );
      else if (threshold !== undefined && row.springbackDeg !== null && row.springbackDeg > threshold.deg)
        findings.push(
          finding('PRC_SPRINGBACK_LARGE', 'warn', ids, `springback ${row.springbackDeg} deg exceeds ${threshold.deg} deg`, {
            value: row.springbackDeg,
            limit: threshold.deg,
            unit: 'deg',
            source: threshold.source.trim(),
          }),
        );
    }
    if (threshold === undefined)
      findings.push(finding('PRC_THRESHOLD_UNSET', 'warn', [params.id], 'no springbackThreshold given: no bend is judged large'));
    if (material.unverified) findings.push(finding('PRC_MATERIAL_UNVERIFIED', 'warn', [params.id], material.unverifiedReasons.join('; ')));
    appendAll(findings, relayedFindings(doc, ctx, params.id));
    const status = findings.some((entry) => entry.severity === 'fail')
      ? 'fail'
      : findings.some((entry) => entry.severity === 'warn')
        ? 'warn'
        : 'pass';
    const data = {
      partId: params.id,
      status,
      findings,
      rows,
      thickness,
      lengthUnit: 'mm',
      angleUnit: 'deg',
      inputs: materialEcho(material),
      method: methodOf(material),
      unverified: material.unverified,
      unverifiedReasons: material.unverifiedReasons,
      reviewRequired: true,
      reviewReason: reviewReasonOf(material),
      provenance: provenanceOf(material),
    };
    const codes = [...new Set(findings.map((entry) => entry.code))].join(', ');
    return report(
      doc,
      `check_process ${params.id}: ${status}, ${rows.length} bend(s), ${findings.length} finding(s)${codes === '' ? '' : ` (${codes})`}. Not approved: review required.`,
      data,
    );
  },
});
