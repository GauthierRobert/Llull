/** lug_check: closed-form margins of a pin-loaded lug (axial net tension / bearing / shear-out, bearing yield, axial + transverse interaction). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { significantNumber } from '@lib/compactNumber';
import { NOT_APPROVED, cntRemediation, refuseCnt } from './codes';
import { evaluateLug, lugGeometryProblem, type LugInput } from './lugMath';

const positive = (value: number | undefined): boolean => value === undefined || (Number.isFinite(value) && value > 0);

const source = (what: string): z.ZodString => z.string().describe(`Where ${what} comes from (chart, handbook, test report); mandatory.`);

const efficiency = (label: string): z.ZodObject<{ value: z.ZodNumber; source: z.ZodString }> =>
  z.object({ value: z.number().describe(`${label} (dimensionless, > 0).`), source: source(label) }).describe(`${label}, with its source.`);

const lugCheckParams = z.object({
  geometry: z
    .object({
      widthMm: z.number().describe('Lug width W across the hole, mm (> hole diameter).'),
      edgeMm: z.number().describe('Edge distance e from the hole centre to the lug end, mm (> hole radius).'),
      holeDiameterMm: z.number().describe('Hole (= pin) diameter D, mm.'),
      thicknessMm: z.number().describe('Lug thickness t, mm (> 0).'),
    })
    .describe('Single-lug geometry, mm.'),
  material: z
    .object({
      ftuMpa: z.number().describe('Ultimate tensile strength Ftu, MPa (> 0).'),
      ftyMpa: z.number().optional().describe('Tensile yield strength Fty, MPa; needed with kbry for the bearing yield margin.'),
      fsuMpa: z
        .number()
        .optional()
        .describe('Ultimate shear strength Fsu, MPa; with it the closed-form shear tear-out allowable is added.'),
      source: source('the material data'),
    })
    .describe('Lug material allowables (B-basis from the programme material source).'),
  efficiency: z
    .object({
      kt: efficiency('net tension efficiency factor Kt (chart value for W / D and the alloy)'),
      kbru: efficiency('ultimate bearing / shear-out efficiency factor Kbru (chart value for e / D and Ftu)'),
      kbry: efficiency('bearing yield efficiency factor Kbry (chart value for e / D)').optional(),
    })
    .describe(
      'Chart efficiency factors of the Air Force stress manual / Bruhn lug method; llull does not tabulate the curves, you read them.',
    ),
  loads: z
    .object({
      axialN: z.number().describe('Limit axial load P through the pin along the lug axis, N (> 0).'),
      transverseN: z
        .number()
        .optional()
        .describe('Limit transverse load Ptr, N (> 0); with transverseAllowableN adds the interaction row.'),
      transverseAllowableN: z
        .number()
        .optional()
        .describe('Ultimate transverse allowable of the lug, N (> 0), from the transverse efficiency chart (Ktru Abr Ftu).'),
      source: source('the limit loads'),
    })
    .describe('Limit loads in N.'),
  factors: z
    .object({
      ultimate: z.number().describe('Ultimate factor of safety FS_u (> 0); no default.'),
      yield: z.number().optional().describe('Yield factor of safety FS_y (> 0); needed for the bearing yield row.'),
      fitting: z.number().describe('Fitting factor FF (> 0); no default.'),
      source: source('the factors'),
    })
    .describe('Factors of safety; none is defaulted.'),
});

type LugParams = z.output<typeof lugCheckParams>;

const n = (value: number): string => significantNumber(value, 4);

function toInput(params: LugParams): LugInput | string {
  const { geometry, material, efficiency: eff, loads, factors } = params;
  const sources = [material.source, eff.kt.source, eff.kbru.source, loads.source, factors.source, eff.kbry?.source ?? 'x'];
  if (sources.some((entry) => entry.trim() === '')) return 'every source string must be non-empty';
  const values = [
    material.ftuMpa,
    material.ftyMpa,
    material.fsuMpa,
    eff.kt.value,
    eff.kbru.value,
    eff.kbry?.value,
    loads.axialN,
    loads.transverseN,
    loads.transverseAllowableN,
  ];
  if (!values.every(positive)) return 'strengths, efficiency factors and loads must be finite and > 0';
  if ((loads.transverseN === undefined) !== (loads.transverseAllowableN === undefined))
    return 'loads.transverseN and loads.transverseAllowableN go together';
  if (eff.kbry !== undefined && (material.ftyMpa === undefined || factors.yield === undefined))
    return 'efficiency.kbry needs material.ftyMpa and factors.yield';
  if (!positive(factors.yield)) return 'factors.yield must be > 0';
  if (!(factors.ultimate > 0 && factors.fitting > 0)) return 'factors.ultimate and factors.fitting must be > 0 (no default)';
  return {
    ...geometry,
    ftuMpa: material.ftuMpa,
    ftyMpa: material.ftyMpa,
    fsuMpa: material.fsuMpa,
    kt: eff.kt.value,
    kbru: eff.kbru.value,
    kbry: eff.kbry?.value,
    axialLimitN: loads.axialN,
    transverseLimitN: loads.transverseN,
    transverseAllowableN: loads.transverseAllowableN,
    factors: { ultimate: factors.ultimate, yield: factors.yield, fitting: factors.fitting },
  };
}

/**
 * @invariant read-only and pure; efficiency factors are inputs with sources (no chart is tabulated); every result unverified + reviewRequired
 *   (the method is not checked against its source, validation/sources.md S10); shear tear-out is the 40 degree plane area 2 t (e - D/2 cos 40)
 * @failure bad geometry / strength / load / factor / empty source -> CNT_INPUT_INVALID; unset factors -> CNT_FACTORS_UNSET (refusals, unchanged doc)
 */
export const lugCheck = defineCommand({
  name: 'lug_check',
  description:
    'Closed-form margins of a single pin-loaded lug (Air Force stress manual / Bruhn method), pure, reads no document. mm, N, MPa. ' +
    'geometry { widthMm, edgeMm, holeDiameterMm, thicknessMm }; material { ftuMpa, ftyMpa?, fsuMpa?, source }; efficiency { kt, kbru, kbry? } ' +
    'each { value, source }: the chart factors (net tension vs W / D, bearing vs e / D) are NOT tabulated by llull, read them and cite them; ' +
    'loads { axialN, transverseN?, transverseAllowableN?, source }; factors { ultimate, yield?, fitting, source } (no defaults). ' +
    'Computes net tension Kt Ftu t (W - D), bearing Kbru Ftu D t, shear tear-out Fsu 2 t (e - D/2 cos 40) (with fsuMpa); the axial allowable is the ' +
    'smallest (governing named); rows lug_axial_ultimate, lug_bearing_yield (kbry + fty + factors.yield) and lug_combined_ultimate (axial + ' +
    'transverse interaction Ra^1.6 + Rtr^1.6 = 1). Always unverified: the method is recalled, not checked against its source. ' +
    'Returns data { areas, allowablesN, governing, margins [{ criterion, ms, equation }], status pass | fail, items, unverified, reviewRequired }.',
  annotations: { readOnly: true },
  params: lugCheckParams,
  run: (doc, params): CommandResult => {
    const input = toInput(params);
    if (typeof input === 'string')
      return refuseCnt(
        doc,
        'lug_check',
        params.factors.ultimate > 0 && params.factors.fitting > 0 ? 'CNT_INPUT_INVALID' : 'CNT_FACTORS_UNSET',
        input,
        [],
        [],
      );
    const problem = lugGeometryProblem(input);
    if (problem !== null) return refuseCnt(doc, 'lug_check', 'CNT_INPUT_INVALID', problem, [], ['geometry']);
    const result = evaluateLug(input);
    const items = [
      {
        code: 'CNT_LUG_METHOD_UNVERIFIED',
        severity: 'warning',
        message: 'the lug equations are not checked against the Air Force stress manual / ESDU text',
        path: 'method',
        remediation: cntRemediation('CNT_LUG_METHOD_UNVERIFIED'),
      },
      ...result.margins
        .filter((margin) => margin.ms < 0)
        .map((margin) => ({
          code: 'CNT_MS_NEGATIVE',
          severity: 'fail',
          message: `${margin.criterion} margin ${n(margin.ms)} < 0`,
          path: margin.criterion,
          remediation: cntRemediation('CNT_MS_NEGATIVE'),
        })),
    ];
    const status = items.some((item) => item.severity === 'fail') ? 'fail' : 'pass';
    return report(
      doc,
      `lug_check: ${status}; allowable ${n(result.axialAllowableN)} N (${result.governing}); ${result.margins.map((margin) => `${margin.criterion} MS ${n(margin.ms)}`).join(', ')}; UNVERIFIED method (Kt / Kbru from ${params.efficiency.kt.source}). ${NOT_APPROVED}`,
      {
        units: { force: 'N', length: 'mm', stress: 'MPa' },
        areas: result.areas,
        allowablesN: result.allowablesN,
        governing: result.governing,
        axialAllowableN: result.axialAllowableN,
        axialRatio: result.axialRatio,
        transverseRatio: result.transverseRatio,
        margins: result.margins.map((margin) => ({ ...margin, unverified: true })),
        status,
        items,
        unverified: true,
        reviewRequired: true,
      },
    );
  },
});
