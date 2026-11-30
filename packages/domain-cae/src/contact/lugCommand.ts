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
      ftuMpa: z
        .number()
        .describe(
          'Ultimate tensile strength Ftux in the lug-axis (load) direction, MPa (> 0); matters for plate and forgings (grain direction).',
        ),
      ftyMpa: z
        .number()
        .optional()
        .describe('Tensile yield strength Ftyx in the lug-axis direction, MPa; needed with efficiency.yieldC for the axial yield margin.'),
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
      kbru: efficiency(
        'ultimate bearing / shear-out efficiency factor Kbru (Bruhn Fig. D1.12 / AFFDL shear-bearing factor, read at e / D on the D / t curve)',
      ),
      yieldC: efficiency('axial yield factor C of the Bruhn yield-factor chart (Py = C (Ftyx / Ftux) Pu)').optional(),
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
        .describe(
          'Ultimate transverse allowable of the lug, N (> 0), from the transverse efficiency chart (Ktru Abr Ftuy, Ftuy = the strength across the lug axis).',
        ),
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

interface Problem {
  readonly code: string;
  readonly message: string;
}

const bad = (message: string): Problem => ({ code: 'CNT_INPUT_INVALID', message });

function toInput(params: LugParams): LugInput | Problem {
  const { geometry, material, efficiency: eff, loads, factors } = params;
  if (!(factors.ultimate > 0 && factors.fitting > 0))
    return { code: 'CNT_FACTORS_UNSET', message: 'factors.ultimate and factors.fitting must be > 0 (no default)' };
  const sources = [material.source, eff.kt.source, eff.kbru.source, loads.source, factors.source, eff.yieldC?.source ?? 'x'];
  if (sources.some((entry) => entry.trim() === '')) return bad('every source string must be non-empty');
  const values = [
    material.ftuMpa,
    material.ftyMpa,
    material.fsuMpa,
    eff.kt.value,
    eff.kbru.value,
    eff.yieldC?.value,
    loads.axialN,
    loads.transverseN,
    loads.transverseAllowableN,
  ];
  if (!values.every(positive)) return bad('strengths, efficiency factors and loads must be finite and > 0');
  if ((loads.transverseN === undefined) !== (loads.transverseAllowableN === undefined))
    return bad('loads.transverseN and loads.transverseAllowableN go together');
  if (eff.yieldC !== undefined && (material.ftyMpa === undefined || factors.yield === undefined))
    return bad('efficiency.yieldC needs material.ftyMpa and factors.yield');
  if (!positive(factors.yield)) return bad('factors.yield must be > 0');
  return {
    ...geometry,
    ftuMpa: material.ftuMpa,
    ftyMpa: material.ftyMpa,
    fsuMpa: material.fsuMpa,
    kt: eff.kt.value,
    kbru: eff.kbru.value,
    yieldC: eff.yieldC?.value,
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
    'geometry { widthMm, edgeMm, holeDiameterMm, thicknessMm }; material { ftuMpa, ftyMpa?, fsuMpa?, source }; efficiency { kt, kbru, yieldC? } ' +
    'each { value, source }: the chart factors (net tension vs W / D, bearing vs e / D) are NOT tabulated by llull, read them and cite them; ' +
    'loads { axialN, transverseN?, transverseAllowableN?, source }; factors { ultimate, yield?, fitting, source } (no defaults). ' +
    'Fold any bearing factor (e.g. FAR 25.623 for pins with relative motion) into factors.fitting and cite it in factors.source. ' +
    'Computes net tension Kt Ftu t (W - D), bearing Kbru Ftu D t, shear tear-out Fsu 2 t (e - D/2 cos 40) (with fsuMpa); the axial allowable is the ' +
    'smallest (governing named); rows lug_axial_ultimate, lug_axial_yield (yieldC + fty + factors.yield) and lug_combined_ultimate (axial + ' +
    'transverse interaction Ra^1.6 + Rtr^1.6 = 1). Always unverified: the method is recalled, not checked against its source. ' +
    'Returns data { areas, allowablesN, governing, margins [{ criterion, ms, equation }], status pass | fail, items, unverified, reviewRequired }.',
  annotations: { readOnly: true },
  params: lugCheckParams,
  run: (doc, params): CommandResult => {
    const input = toInput(params);
    if ('code' in input) return refuseCnt(doc, 'lug_check', input.code, input.message, [], []);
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
