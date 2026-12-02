/** am_calibration_step: one step of the inherent-strain calibration of a coupon case (PHY-16 §4 `am_calibrate_inherent_strain`, §13.6). */

import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { convertValue, isUnitFailure } from '@lib/quantity';
import { significantNumber } from '@lib/compactNumber';
import { lengthUnitName } from '../decks/units';
import { analysisIdSchema } from '../shared/schemas';
import { amCase, amSettings, isRefusal } from './access';
import { calibrationStep, DEFAULT_CALIBRATION_TOLERANCE, MAX_CALIBRATION_SOLVES, type CalibrationTrial } from './calibration';
import { refusePrc } from './codes';
import { INHERENT_STRAIN_LIMIT } from './strainLimit';

const REVIEW_REASON =
  'Computed by llull, not approved: a one-parameter secant fit of the inherent strain to one probe of one coupon, valid for this mesh and layer lumping only. A qualified person must review it before it drives a build.';

const COMMAND = 'am_calibration_step';
const DISPLACEMENT_PROBES: readonly string[] = ['u_x', 'u_y', 'u_z', 'u_mag'];
const sig = (value: number): string => significantNumber(value, 6);

const ratioSchema = (axis: string): z.ZodNumber =>
  z.number().describe(`Share of the strain scale along the build-frame ${axis} axis (finite; the strain is scale x ratio).`);

/**
 * @affects none; data = { action: 'solve', analysisId, scale, strain { exx, eyy, ezz }, probeId, phase, iteration, maxSolves } | { action: 'done', analysisId, fit,
 *   scale, fitted { exx, eyy, ezz }, ratios, residual { value, relative, unit }, measured, iterations, history[], tolerance, unverified, unverifiedReasons[], reviewRequired,
 *   store { command, params } }
 * @invariant read-only and deterministic: the fit is the secant on the probe reading over the strain scale s of epsilon* = s (rx, ry, rz) with the origin as a free
 *   first point (no strain, no distortion); nothing is stored: `store.params` is the explicit set_inherent_strain call the caller may make (calibrated true, the measured source)
 * @failure unknown / other-type case, no set-up -> FEA_ANALYSIS_NOT_FOUND / PRC_CASE_TYPE / PRC_BUILD_SETUP_MISSING; fit orthotropic_xy (two unknowns, one measurement) ->
 *   PRC_CALIBRATION_UNDERDETERMINED; bad probe / phase / value / unit / bounds / ratios / tolerance / trials -> PRC_CALIBRATION_INPUT_INVALID; root outside the bounds ->
 *   PRC_CALIBRATION_OUT_OF_BOUNDS; probe without response -> PRC_CALIBRATION_NO_SENSITIVITY; no convergence in the solve cap -> PRC_CALIBRATION_NOT_CONVERGED (refusals)
 */
export const amCalibrationStep = defineCommand({
  name: 'am_calibration_step',
  description:
    'One step of the inherent-strain calibration of an am_build_distortion coupon case against a measured distortion (PHY-16 §5.3). Fits ONE scale s of the ' +
    'strain epsilon* = s x (ratios) so that a result probe of the solved build reads the measured value. Distortion is linear in the strain (u = 0 at s = 0), so the ' +
    `secant lands on the root in 2 to 3 solves (cap ${MAX_CALIBRATION_SOLVES}). The command is stateless: pass the solves done so far in trials ({ scale, value } with value the ` +
    'probe reading from process_report, in the analysis length unit) and it answers { action: solve, scale, strain } (set that strain with set_inherent_strain on a COPY of the case, ' +
    'fea_solve, read the probe, append a trial) or { action: done } with the fitted strain, residual, history, unverified and reviewRequired; the result is never stored: ' +
    'data.store holds the explicit set_inherent_strain call (calibrated true, source = the measurement) the caller may make. Prefer the host tool am_calibrate_inherent_strain, ' +
    'which runs this loop. fit orthotropic_xy needs two independent measurements: it is refused (PRC_CALIBRATION_UNDERDETERMINED); use scalar with ratios for a known exx : eyy : ezz. ' +
    'A fit from one coupon, one probe and this mesh is unverified until compared with a second part; computed by llull, not approved. Read-only.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    analysisId: analysisIdSchema.describe(
      'Id of the am_build_distortion coupon case with a build set-up (am_build_setup), a result probe and a mesh.',
    ),
    measured: z
      .object({
        probe: z
          .string()
          .describe(
            'Id of a result probe of the case (affected[0] of add_result_probe) reading u_x, u_y, u_z or u_mag: where the coupon was measured.',
          ),
        value: z
          .number()
          .describe('The measured reading at that point (a displacement, signed for u_x / u_y / u_z, positive for u_mag), non-zero.'),
        unit: z.string().describe("Length unit of value, e.g. 'mm', 'um', 'in': converted to the analysis unit system of the case."),
        source: z
          .string()
          .describe(
            'Where the measurement comes from (coupon id, instrument, report): mandatory, becomes the source of the stored strain.',
          ),
      })
      .describe('The measured distortion of the coupon the strain is fitted to.'),
    fit: z
      .enum(['scalar', 'orthotropic_xy'])
      .describe(
        "'scalar': one scale of the fixed ratios. 'orthotropic_xy' (exx and eyy independent) needs two measurements and is refused here.",
      ),
    bounds: z
      .object({
        min: z.number().describe('Lowest strain scale tried (dimensionless).'),
        max: z.number().describe('Highest strain scale tried (dimensionless), above min.'),
      })
      .describe(
        `Explicit range of the strain scale s; the fitted strain must stay below ${INHERENT_STRAIN_LIMIT} in magnitude. A root outside is refused, never extrapolated.`,
      ),
    ratios: z
      .object({ exx: ratioSchema('x'), eyy: ratioSchema('y'), ezz: ratioSchema('z (build direction)') })
      .optional()
      .describe('Fixed direction of the strain (epsilon* = s x ratios). Absent: (1, 1, 1), an isotropic shrinkage.'),
    phase: z
      .string()
      .optional()
      .describe(
        "Phase whose probe reading is fitted: 'build' (end of the build) or a release step name. Absent: the last phase of the case.",
      ),
    tolerance: z
      .number()
      .optional()
      .describe(
        `Relative residual |reading - measured| / |measured| the fit must reach, in (0, 0.5]. Absent: ${DEFAULT_CALIBRATION_TOLERANCE}.`,
      ),
    trials: z
      .array(
        z.object({
          scale: z.number().describe('Strain scale solved.'),
          value: z.number().describe('Probe reading of that solve, analysis length unit.'),
        }),
      )
      .max(MAX_CALIBRATION_SOLVES)
      .optional()
      .describe('The solves done so far, in order; absent or empty: the first step.'),
  }),
  run: (doc, params): CommandResult => {
    const found = amCase(doc, COMMAND, params.analysisId);
    if (isRefusal(found)) return found;
    const { analysis } = found;
    const settings = amSettings(doc, COMMAND, analysis);
    if (isRefusal(settings)) return settings;
    const invalid = (message: string, path: string): CommandResult =>
      refusePrc(doc, COMMAND, 'PRC_CALIBRATION_INPUT_INVALID', message, [analysis.id], [path]);
    if (params.fit === 'orthotropic_xy')
      return refusePrc(
        doc,
        COMMAND,
        'PRC_CALIBRATION_UNDERDETERMINED',
        'orthotropic_xy has two unknowns (exx, eyy) and one measured value cannot determine them',
        [analysis.id],
        ['fit'],
      );
    const { measured, bounds } = params;
    const probe = Object.hasOwn(analysis.probes, measured.probe) ? analysis.probes[measured.probe] : undefined;
    if (probe === undefined || !DISPLACEMENT_PROBES.includes(probe.quantity))
      return invalid(`measured.probe '${measured.probe}' is not a displacement probe (u_x, u_y, u_z, u_mag) of the case`, 'measured.probe');
    if (measured.source.trim() === '') return invalid('measured.source is blank: say where the measurement comes from', 'measured.source');
    const unit = lengthUnitName(analysis.unitSystem);
    const converted = convertValue(measured.value, measured.unit, unit);
    if (isUnitFailure(converted)) return invalid(`measured.unit: ${converted.message}`, 'measured.unit');
    const target = converted.value;
    if (!Number.isFinite(target) || target === 0 || (probe.quantity === 'u_mag' && target < 0))
      return invalid(`measured.value ${measured.value} ${measured.unit} must be finite, non-zero (positive for u_mag)`, 'measured.value');
    const ratios = params.ratios ?? { exx: 1, eyy: 1, ezz: 1 };
    const largest = Math.max(Math.abs(ratios.exx), Math.abs(ratios.eyy), Math.abs(ratios.ezz));
    if (!Number.isFinite(largest) || largest === 0) return invalid('ratios must be finite and not all zero', 'ratios');
    const reach = Math.max(Math.abs(bounds.min), Math.abs(bounds.max)) * largest;
    if (!Number.isFinite(bounds.min) || !Number.isFinite(bounds.max) || bounds.min >= bounds.max || reach >= INHERENT_STRAIN_LIMIT)
      return invalid(
        `bounds must be finite with min < max and keep the strain below ${INHERENT_STRAIN_LIMIT} (largest ${reach})`,
        'bounds',
      );
    const tolerance = params.tolerance ?? DEFAULT_CALIBRATION_TOLERANCE;
    if (!(tolerance > 0 && tolerance <= 0.5)) return invalid(`tolerance ${tolerance} must be in (0, 0.5]`, 'tolerance');
    const phases = ['build', ...settings.am.releaseSteps.map((step) => step.name)];
    const phase = params.phase ?? phases[phases.length - 1] ?? 'build';
    if (!phases.includes(phase)) return invalid(`phase '${phase}' is not one of ${phases.join(', ')}`, 'phase');
    const trials: readonly CalibrationTrial[] = params.trials ?? [];
    if (trials.some((trial) => !Number.isFinite(trial.scale) || !Number.isFinite(trial.value)))
      return invalid('trials must hold finite scales and values', 'trials');
    if (trials.some((trial, index) => trial.scale === 0 || trials.findIndex((other) => other.scale === trial.scale) !== index))
      return invalid('trials must hold distinct non-zero scales (the origin, no strain, is implicit: it reads 0)', 'trials');

    const step = calibrationStep({ target, bounds, tolerance, trials });
    if (step.kind === 'refused') return refusePrc(doc, COMMAND, step.code, step.message, [analysis.id], ['trials']);
    const strainOf = (scale: number): { exx: number; eyy: number; ezz: number } => ({
      exx: scale * ratios.exx,
      eyy: scale * ratios.eyy,
      ezz: scale * ratios.ezz,
    });
    if (step.kind === 'solve') {
      const strain = strainOf(step.scale);
      const data = {
        action: 'solve',
        analysisId: analysis.id,
        scale: step.scale,
        strain,
        probeId: measured.probe,
        phase,
        iteration: step.iteration,
        maxSolves: MAX_CALIBRATION_SOLVES,
      };
      return report(
        doc,
        `${COMMAND}: '${analysis.id}' solve ${step.iteration} of at most ${MAX_CALIBRATION_SOLVES} at scale ${sig(step.scale)} (exx ${sig(strain.exx)}, eyy ${sig(strain.eyy)}, ezz ${sig(strain.ezz)}), then read probe '${measured.probe}' in phase '${phase}'.`,
        data,
      );
    }
    return report(doc, ...doneReport(analysis.id, { params, ratios, target, unit, tolerance, trials, phase, step, strainOf }));
  },
});

interface DoneInput {
  readonly params: {
    readonly measured: { readonly probe: string; readonly value: number; readonly unit: string; readonly source: string };
    readonly fit: string;
  };
  readonly ratios: { readonly exx: number; readonly eyy: number; readonly ezz: number };
  readonly target: number;
  readonly unit: string;
  readonly tolerance: number;
  readonly trials: readonly CalibrationTrial[];
  readonly phase: string;
  readonly step: { readonly scale: number; readonly residual: number; readonly relative: number; readonly iterations: number };
  readonly strainOf: (scale: number) => { exx: number; eyy: number; ezz: number };
}

/** The summary and data of a converged fit. */
function doneReport(analysisId: string, input: DoneInput): [string, unknown] {
  const { params, ratios, target, unit, tolerance, trials, phase, step, strainOf } = input;
  const fitted = strainOf(step.scale);
  const source = `calibrated against ${params.measured.source.trim()} (${params.measured.value} ${params.measured.unit} at probe ${params.measured.probe}, phase ${phase}) by am_calibrate_inherent_strain`;
  const reasons = [
    'fitted to one probe of one coupon on this mesh and layer lumping: it is not validated on another geometry, orientation or scan strategy',
    'the measured value is the caller input, not checked by llull',
  ];
  const data = {
    action: 'done',
    analysisId,
    fit: params.fit,
    scale: step.scale,
    fitted,
    ratios,
    residual: { value: step.residual, relative: step.relative, unit },
    measured: { ...params.measured, valueInAnalysisUnit: target, phase },
    iterations: step.iterations,
    history: trials.map((trial) => ({ scale: trial.scale, value: trial.value, residual: trial.value - target })),
    tolerance,
    unverified: true,
    unverifiedReasons: reasons,
    reviewRequired: true,
    reviewReason: REVIEW_REASON,
    store: { command: 'set_inherent_strain', params: { analysisId, ...fitted, source, calibrated: true } },
  };
  const summary =
    `${COMMAND}: '${analysisId}' fitted scale ${sig(step.scale)} in ${step.iterations} solve(s): exx ${sig(fitted.exx)}, eyy ${sig(fitted.eyy)}, ezz ${sig(fitted.ezz)}; ` +
    `residual ${sig(step.residual)} ${unit} (${sig(step.relative * 100)} %) at probe '${params.measured.probe}'. UNVERIFIED (one coupon, one probe); not stored: ` +
    'call set_inherent_strain with data.store.params to keep it. Not approved: review required.';
  return [summary, data];
}
