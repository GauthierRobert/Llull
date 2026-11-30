/** process_report: the AM process picture of one am_build_distortion case in one deterministic read (PHY-16 §4, FR-PRC-07..09, 14, 16, 17). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { toMetres } from '@core/model/units';
import { buildDeckContext } from '../decks/context';
import { lengthUnitName } from '../decks/units';
import { analysisLengthMetres } from '../shared/defaults';
import { analysisIdSchema } from '../shared/schemas';
import { trustedRecord } from '../shared/trust';
import { amCase, amSettings, isRefusal } from './access';
import { checkAmItems } from './check';
import { refusePrc } from './codes';
import { DEFAULT_BANDS_DEG, overhangInputProblem } from './overhang';
import { amLayerPlan } from './layers';
import { amResultSets } from './results';
import { curvatureProblem, curvatureRows, overhangRows, phaseRows, readingsOf, type CurvatureRequest } from './reportSections';
import { REVIEW_REASON } from './springbackRows';

const COMMAND = 'process_report';
const MAX_PROBES = 64;

const round = (value: number): number => Number(value.toPrecision(12));

/**
 * @affects none; data = { analysisId, state, lengthUnit, setup { buildDirection, layerHeight, plate, supports, inherentStrain, releaseSteps }, layers { count, emptyLayers } | null,
 *   checks[], phases[{ name, step, maxDisplacement, maxVonMises, probes[] }], maxDistortion { value, at, phase } | null, curvature[] | null, overhang[] | null, status, unverified,
 *   unverifiedReasons[], reviewRequired }
 * @invariant read-only and deterministic: numbers are shown only for results that verify against their artifact (state solved), never recomputed; only the end of the build and each
 *   release step are solved phases (per-layer values are not stored); `unverified` is true for an uncalibrated or missing inherent strain; overhang runs check_am_overhang through execute
 * @failure unknown case -> FEA_ANALYSIS_NOT_FOUND; other type -> PRC_CASE_TYPE; no build set-up -> PRC_BUILD_SETUP_MISSING; bad curvature request -> PRC_REPORT_PARAMS_INVALID (refusals)
 */
export const processReport = defineCommand({
  name: 'process_report',
  description:
    'One deterministic report of an additive-build (am_build_distortion) case: the build set-up (direction, layer height, plate, supports, inherent strain with its source and ' +
    'calibrated flag, release steps), the layer plan of the mesh (non-empty layer count, empty layers), the set-up and mesh findings (PRC_* codes, as check_analysis), and, when the case is ' +
    'solved and its results verify against their artifact, each stored phase (the end of the build, then every release step) with its largest displacement / von Mises, the value of every ' +
    'result probe and the overall maximum distortion. curvature { probeIds (at least 3 displacement probes of one component u_x / u_y / u_z, distinct positions along axis), axis } fits ' +
    'u(s) = c0 + c1 s + kappa/2 s^2 per phase (kappa in 1/length of the analysis unit; exact for a parabola) for a beam-like part. overhang { threshold?, bandsDeg? } also runs check_am_overhang ' +
    'on every built part along the case build direction (explicit threshold { downskinDeg, source } only; no default). Per-layer values are not stored: only the end of the build and the ' +
    'release steps are solved phases. unverified is true for an uncalibrated or missing inherent strain. Without results the set-up, findings and overhang still report (state says why). Read-only; ' +
    'computed by llull, not approved. Next: fix the findings, fea_mesh / fea_solve, then compare with a measured part.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    analysisId: analysisIdSchema,
    curvature: z
      .object({
        probeIds: z
          .array(z.string())
          .max(MAX_PROBES)
          .describe(
            'Probe ids (affected[0] of add_result_probe), at least 3, all reading the same u_x / u_y / u_z, at distinct positions along axis.',
          ),
        axis: z.enum(['x', 'y', 'z']).describe('Document axis the probes are spread along (the beam axis).'),
      })
      .optional()
      .describe('Fit the curvature of a beam-like part from displacement probes, per phase.'),
    overhang: z
      .object({
        threshold: z
          .object({
            downskinDeg: z.number().describe('Faces strictly below this downskin angle (degrees, (0, 90]) need support.'),
            source: z.string().describe('Where the rule comes from; mandatory.'),
          })
          .optional()
          .describe('The explicit support rule; absent: bands only with PRC_OVERHANG_THRESHOLD_UNSET.'),
        bandsDeg: z
          .array(z.number())
          .max(32)
          .optional()
          .describe('Reporting band edges in degrees, 0 first, 90 last, strictly increasing.'),
      })
      .optional()
      .describe('Also run check_am_overhang on every built part along the build direction.'),
  }),
  run: (doc, params, ctx?: ExecutionContext): CommandResult => {
    const found = amCase(doc, COMMAND, params.analysisId);
    if (isRefusal(found)) return found;
    const { analysis } = found;
    const setup = amSettings(doc, COMMAND, analysis);
    if (isRefusal(setup)) return setup;
    const { am } = setup;
    const request: CurvatureRequest | undefined = params.curvature;
    const problem = request === undefined ? null : curvatureProblem(analysis, request);
    if (problem !== null) return refusePrc(doc, COMMAND, 'PRC_REPORT_PARAMS_INVALID', problem, [analysis.id], ['curvature']);

    const overhangProblem =
      params.overhang === undefined ? null : overhangInputProblem(params.overhang.bandsDeg ?? DEFAULT_BANDS_DEG, params.overhang.threshold);
    if (overhangProblem !== null)
      return refusePrc(
        doc,
        COMMAND,
        'PRC_REPORT_PARAMS_INVALID',
        `overhang.${overhangProblem.path}: ${overhangProblem.message}`,
        [analysis.id],
        ['overhang'],
      );

    const trust = trustedRecord(doc, analysis, ctx?.feaArtifacts);
    const mesh = trust.meshArtifact;
    const results = trust.resultsArtifact;
    const documentToAnalysis = toMetres(doc, 1) / analysisLengthMetres(analysis.unitSystem);
    const lengthToAnalysis = (mesh === null ? null : buildDeckContext(doc, analysis.id, mesh)?.lengthToAnalysis) ?? documentToAnalysis;
    const plan = mesh === null ? null : amLayerPlan(analysis, am, mesh, lengthToAnalysis);
    const layers =
      plan === null || 'code' in plan ? null : { count: plan.layers.length, emptyLayers: plan.emptyLayers, buildParts: plan.buildParts };
    const checks = checkAmItems(analysis, mesh, trust.state === 'solved' ? results : null, lengthToAnalysis);

    const solved = trust.state === 'solved' && mesh !== null && results !== null && trust.results !== null;
    const readings = solved ? readingsOf(analysis, mesh, results, lengthToAnalysis) : [];
    const phases = solved ? phaseRows(amResultSets(analysis, mesh, results, lengthToAnalysis), readings, trust.results) : [];
    const worst = phases.reduce<{ value: number; at: readonly number[]; phase: string } | null>(
      (best, phase) =>
        phase.maxDisplacement !== null && (best === null || phase.maxDisplacement.value > best.value)
          ? { value: phase.maxDisplacement.value, at: phase.maxDisplacement.at, phase: phase.name }
          : best,
      null,
    );
    const curvature = request === undefined || !solved ? null : curvatureRows(analysis, readings, request, lengthToAnalysis, phases);
    const overhang = params.overhang === undefined ? null : overhangRows(doc, analysis, am, params.overhang, ctx);

    const strain = am.inherentStrain;
    const reasons =
      strain === undefined
        ? ['no inherent strain set']
        : strain.calibrated
          ? []
          : [`inherent strain not calibrated (source: ${strain.source})`];
    const failed =
      checks.some((item) => item.severity === 'error') ||
      (overhang ?? []).some((row) => row['status'] === 'fail' || row['status'] === 'refused');
    const status = failed
      ? 'fail'
      : checks.length > 0 || reasons.length > 0 || (overhang ?? []).some((row) => row['status'] === 'warn')
        ? 'warn'
        : 'pass';
    const unit = lengthUnitName(analysis.unitSystem);
    const data = {
      analysisId: analysis.id,
      state: trust.state,
      problem: trust.problem,
      lengthUnit: unit,
      setup: {
        buildDirection: am.buildDirection,
        layerHeight: am.layerHeight,
        plateEntityId: am.plateEntityId,
        supportEntityIds: am.supportEntityIds,
        inherentStrain: strain ?? null,
        releaseSteps: am.releaseSteps.map((step) => ({ name: step.name, remove: step.remove })),
      },
      layers,
      perLayerResults: 'not stored: only the end of the build and each release step are solved phases',
      checks,
      phases,
      maxDistortion: worst === null ? null : { ...worst, value: round(worst.value), unit },
      curvature,
      curvatureUnit: `1/${unit}`,
      overhang,
      status,
      unverified: reasons.length > 0,
      unverifiedReasons: reasons,
      reviewRequired: true,
      reviewReason: REVIEW_REASON,
    };
    const parts = [
      `state ${trust.state}`,
      layers === null
        ? 'no mesh'
        : `${layers.count} layer(s)${layers.emptyLayers.length > 0 ? `, ${layers.emptyLayers.length} empty` : ''}`,
      `${checks.length} finding(s)`,
      worst === null ? 'no results' : `max distortion ${round(worst.value)} ${unit} in '${worst.phase}'`,
      overhang === null ? '' : `overhang ${overhang.map((row) => `${String(row['id'])}: ${String(row['status'])}`).join(', ')}`,
      reasons.length > 0 ? `UNVERIFIED (${reasons.join('; ')})` : '',
    ].filter((part) => part !== '');
    return report(doc, `${COMMAND}: '${analysis.id}' ${parts.join('; ')}. Status ${status}. Not approved: review required.`, data);
  },
});
