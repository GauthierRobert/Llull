/**
 * am_calibrate_inherent_strain (PHY-16 PRC-b): the host loop of the inherent-strain calibration. One private copy of the document (the same `levelHost`
 * as `run_convergence_study`): `set_inherent_strain` with the trial the registry command `am_calibration_step` asks for -> the real `fea_solve` transport -> the
 * probe reading of `process_report` -> the next step, until the step says done or refuses. The server only loops; the secant, the bounds, the tolerance, the
 * solve cap and the result shaping are the plugin's. The live document is never changed: the fitted strain is reported, storing it stays the caller's
 * explicit `set_inherent_strain`.
 */

import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { isRecord } from '@lib/isRecord';
import type { AmCalibrationOptions, FeaHost, FeaSolveOptions, FeaToolResult } from '@protocol/index';
import type { FeArtifactStore } from './artifactStore';
import { levelHost } from './feaConvergence';
import { feaFailure } from './feaCommon';

const TOOL = 'am_calibrate_inherent_strain';
/** Hard stop of the loop if the step command ever fails to end it (its own cap is `MAX_CALIBRATION_SOLVES`). */
const LOOP_GUARD = 16;

export interface FeaCalibrateDeps {
  readonly store: FeArtifactStore;
  /** The fea_solve transport (the real one in the port; a fake in the tests). */
  readonly solve: (analysisId: string, options: FeaSolveOptions, host: FeaHost) => Promise<FeaToolResult>;
}

interface Trial {
  readonly scale: number;
  readonly value: number;
}

const aborted = (host: FeaHost): boolean => host.signal?.aborted === true;

/** The code a result carries: the command's `error.code`, a transport's `data.code`, else `fallback` (the documented code of the step that failed). */
const codeOf = (result: CommandResult | FeaToolResult, fallback: string): string => {
  const error = 'error' in result ? result.error : undefined;
  if (error !== undefined) return error.code;
  return isRecord(result.data) && typeof result.data['code'] === 'string' ? result.data['code'] : fallback;
};

/** The probe reading of `phase` in the solved copy (process_report, which re-verifies the results against their artifact), or a failure. */
function readProbe(host: FeaHost, deps: FeaCalibrateDeps, analysisId: string, probeId: string, phase: string): number | FeaToolResult {
  const report = execute(host.getDoc(), 'process_report', { analysisId }, { ...defaultContext(), feaArtifacts: deps.store });
  if (report.rejected === true) return feaFailure(TOOL, codeOf(report, 'PRC_RESULTS_MISSING'), report.summary, [analysisId]);
  const data = isRecord(report.data) ? report.data : {};
  const phases = Array.isArray(data['phases']) ? data['phases'] : [];
  const row = phases.find((entry): entry is Record<string, unknown> => isRecord(entry) && entry['name'] === phase);
  const probes = row !== undefined && Array.isArray(row['probes']) ? row['probes'] : [];
  const probe = probes.find((entry): entry is Record<string, unknown> => isRecord(entry) && entry['probeId'] === probeId);
  const value = probe?.['value'];
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const why =
    probe !== undefined
      ? `probe '${probeId}' has no reading in phase '${phase}': its node is removed or inactive in that phase (move the probe to a node that exists from the start, or choose another phase)`
      : `the solve left no reading of probe '${probeId}' in phase '${phase}' (state ${String(data['state'])}); run fea_mesh first and check the probe and the phase`;
  return feaFailure(TOOL, 'PRC_RESULTS_MISSING', why, [analysisId]);
}

/**
 * @failure a refusal of am_calibration_step (bad input, orthotropic_xy, root outside the bounds, no sensitivity, no convergence) -> its PRC_CALIBRATION_* code;
 *   set_inherent_strain refused / fea_solve failed (FEA_MESH_MISSING, FEA_SOLVER_FAILED, ...) -> that code, the live document untouched; cancelled -> PRC_CALIBRATION_CANCELLED
 */
export async function runAmCalibration(
  analysisId: string,
  options: AmCalibrationOptions,
  host: FeaHost,
  deps: FeaCalibrateDeps,
): Promise<FeaToolResult> {
  const sandbox = levelHost(host.getDoc(), deps.store, host);
  const trials: Trial[] = [];
  for (let round = 0; round < LOOP_GUARD; round++) {
    if (aborted(host)) return feaFailure(TOOL, 'PRC_CALIBRATION_CANCELLED', 'cancelled by its caller; nothing was stored', [analysisId]);
    const step = execute(sandbox.getDoc(), 'am_calibration_step', { ...options.params, analysisId, trials }, defaultContext());
    if (step.rejected === true) return feaFailure(TOOL, codeOf(step, 'PRC_CALIBRATION_INTERNAL'), step.summary, [analysisId]);
    const data = isRecord(step.data) ? step.data : {};
    if (data['action'] === 'done')
      return {
        summary: step.summary.replace('am_calibration_step:', `${TOOL}:`),
        affected: [analysisId],
        isError: false,
        data: { ...data, documentChanged: false },
      };
    const strain = isRecord(data['strain']) ? data['strain'] : {};
    const scale = data['scale'];
    const probeId = data['probeId'];
    const phase = data['phase'];
    if (typeof scale !== 'number' || typeof probeId !== 'string' || typeof phase !== 'string')
      return feaFailure(TOOL, 'PRC_CALIBRATION_INTERNAL', `am_calibration_step answered neither done nor a solve: ${step.summary}`, [
        analysisId,
      ]);
    host.onProgress?.(`${TOOL} ${analysisId} solve ${trials.length + 1}: scale ${scale}`);
    const applied = sandbox.applyCommand('set_inherent_strain', {
      analysisId,
      exx: strain['exx'],
      eyy: strain['eyy'],
      ezz: strain['ezz'],
      source: `calibration trial ${trials.length + 1} (scratch copy, not stored)`,
      calibrated: false,
    });
    if (applied.isError) return feaFailure(TOOL, codeOf(applied, 'PRC_INHERENT_STRAIN_INVALID'), applied.summary, [analysisId]);
    const solved = await deps.solve(analysisId, options.timeoutS === undefined ? {} : { timeoutS: options.timeoutS }, sandbox);
    if (aborted(host))
      return feaFailure(TOOL, 'PRC_CALIBRATION_CANCELLED', 'cancelled by its caller during a solve; nothing was stored', [analysisId]);
    if (solved.isError)
      return feaFailure(TOOL, codeOf(solved, 'FEA_SOLVER_FAILED'), `solve ${trials.length + 1} failed: ${solved.summary}`, [analysisId]);
    const value = readProbe(sandbox, deps, analysisId, probeId, phase);
    if (typeof value !== 'number') return value;
    trials.push({ scale, value });
  }
  return feaFailure(TOOL, 'PRC_CALIBRATION_INTERNAL', `no end after ${LOOP_GUARD} rounds`, [analysisId]);
}
