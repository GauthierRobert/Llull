/**
 * Pieces of the `topology_solve` transport shared by the voxel and the mesh runs: the result reader, the failure vocabulary, the deadline rule and
 * the resume state of a finished or checkpointed run.
 */

import type { TopologyConstraint, TopologyHistoryRow } from '@core/model/topology';
import type { FeaToolResult } from '@protocol/index';
import { isRecord } from '@lib/isRecord';
import type { TopologySolveOutput } from '@cae/index';
import { feaFailure } from '../fea/feaCommon';
import { f64Values, type JobRun } from './computeJob';
import { nativeInstallHint } from './nativeBinary';
import type { ResumeState, TopologyDevice } from './topologyJobFiles';

export const TOOL = 'topology_solve';
export const DEFAULT_TOPOLOGY_TIMEOUT_S = 1800;
/** Share of `timeoutS` the job may run before it checkpoints itself, and the least margin kept for the final solve and the outputs. */
const DEADLINE_SHARE = 0.9;
const DEADLINE_MARGIN_S = 5;

/**
 * The job's wall-clock budget for a hard timeout of `seconds`: about 90 % of it, at least `DEADLINE_MARGIN_S` short of it. Below the margin it
 * is 0: the job checkpoints after its first iteration, so even a tiny timeout keeps the margin for the final solve and the outputs.
 */
export const deadlineOf = (seconds: number): number =>
  Math.max(0, Math.min(Math.floor(seconds * DEADLINE_SHARE), seconds - DEADLINE_MARGIN_S));

export interface TopologySolveOptions {
  readonly timeoutS?: number;
  /** Continue the last run of the study (finished or checkpointed: its design, warm start and optimiser state). */
  readonly resumeFromLast?: boolean;
  readonly device?: TopologyDevice;
}

export const failure = (code: string, message: string, ids: readonly string[], extra: Record<string, unknown> = {}): FeaToolResult => ({
  ...feaFailure(TOOL, code, message, ids),
  data: { code, ...extra },
});

type Status = 'converged' | 'max_iterations' | 'checkpoint';

export interface ParsedResult extends Omit<TopologySolveOutput, 'status'> {
  readonly status: Status;
}

const isConstraint = (value: unknown): value is TopologyConstraint =>
  isRecord(value) &&
  (value['name'] === 'volume' || value['name'] === 'compliance' || value['name'] === 'displacement') &&
  (value['label'] === undefined || typeof value['label'] === 'string') &&
  typeof value['value'] === 'number' &&
  typeof value['limit'] === 'number' &&
  typeof value['satisfied'] === 'boolean';

/** Native warning codes about the linear solver or the optimiser that the artifact keeps (the others are transient transport facts). */
const SOLVER_WARNINGS: ReadonlySet<string> = new Set(['TOP_SOLVER_FALLBACK', 'TOP_OC_GRAVITY']);

/** The `result.json` fields the artifact needs, or an explanation. */
export function parseResult(text: string, version: string): ParsedResult | string {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return 'result.json is not JSON';
  }
  if (!isRecord(value)) return 'result.json is not an object';
  const {
    compliance,
    perLoadCase,
    iterations,
    status,
    history,
    device,
    deterministic,
    optimizer,
    constraints,
    projection,
    solver,
    warnings,
  } = value;
  if (
    typeof compliance !== 'number' ||
    !isRecord(perLoadCase) ||
    typeof iterations !== 'number' ||
    (status !== 'converged' && status !== 'max_iterations' && status !== 'checkpoint') ||
    !Array.isArray(history) ||
    (device !== 'cpu' && device !== 'gpu') ||
    typeof deterministic !== 'boolean'
  )
    return 'result.json lacks compliance, perLoadCase, iterations, status, history, device or deterministic';
  const beta = isRecord(projection) ? projection['beta'] : undefined;
  const eta = isRecord(projection) ? projection['eta'] : undefined;
  const kind = isRecord(solver) ? solver['kind'] : undefined;
  const solverWarnings = (Array.isArray(warnings) ? warnings : []).flatMap((warning: unknown) =>
    isRecord(warning) && SOLVER_WARNINGS.has(String(warning['code'])) && typeof warning['message'] === 'string'
      ? [{ code: String(warning['code']), message: warning['message'] }]
      : [],
  );
  return {
    compliance,
    perLoadCase: perLoadCase as Record<string, number>,
    iterations,
    status,
    history: history as TopologyHistoryRow[],
    device,
    deterministic,
    version,
    ...(optimizer === 'oc' || optimizer === 'mma' ? { optimizer } : {}),
    ...(Array.isArray(constraints) && constraints.every(isConstraint) ? { constraints } : {}),
    ...(typeof beta === 'number' && typeof eta === 'number' ? { projection: { beta, eta } } : {}),
    ...(kind === 'multigrid' || kind === 'jacobi' ? { solverKind: kind } : {}),
    ...(solverWarnings.length > 0 ? { solverWarnings } : {}),
  };
}

/** Native job refusals that keep their own TOP_* code (every other failure is TOP_SOLVER_FAILED). */
const NATIVE_REFUSALS: ReadonlySet<string> = new Set([
  'TOP_GRID_TOO_LARGE',
  'TOP_MESH_TOO_LARGE',
  'TOP_SYMMETRY_UNPAIRED',
  'TOP_EXTRUSION_COLUMN_MIXED',
]);

/** Native failure -> the TOP_* code the agent sees (the job's own code is kept in `data.nativeCode`). */
export function topCode(run: JobRun): string {
  if (run.code === 'NATIVE_TIMEOUT') return 'TOP_SOLVER_TIMEOUT';
  if (run.code === 'NATIVE_TOOL_MISSING') return 'TOP_TOOL_MISSING';
  return run.code !== undefined && NATIVE_REFUSALS.has(run.code) ? run.code : 'TOP_SOLVER_FAILED';
}

export function missingTool(studyId: string): FeaToolResult {
  return failure(
    'TOP_TOOL_MISSING',
    `llull-compute is not installed: topology_solve has no TypeScript fallback. NATIVE_TOOL_MISSING: ${nativeInstallHint('llull-compute')}.`,
    [studyId],
    { nativeCode: 'NATIVE_TOOL_MISSING' },
  );
}

/** One progress line; a resumed run continues the numbering (`done` iterations were run before, the cap is the study's total). */
export const progressLine = (event: Readonly<Record<string, unknown>>, done: number): string => {
  const number = (key: string): string => (typeof event[key] === 'number' ? Number(event[key]).toPrecision(6) : '?');
  const count = (key: string): string => (typeof event[key] === 'number' ? String(Number(event[key]) + done) : '?');
  return `${TOOL}: iteration ${count('it')}/${count('total')} compliance ${number('compliance')} volume ${number('volume')} change ${number('change')}`;
};

export interface Outputs {
  readonly field: Buffer;
  readonly design: Buffer;
  readonly result: Buffer;
  readonly displacements?: Buffer;
  readonly state?: Buffer;
  readonly mma?: Buffer;
}

/** The resume state a run leaves behind (the native outputs plus the accumulated iteration count and history). */
export function resumeStateOf(outputs: Outputs, iterations: number, history: readonly TopologyHistoryRow[]): ResumeState {
  const copy = new Uint8Array(outputs.design.length);
  copy.set(outputs.design);
  const displacements = outputs.displacements === undefined ? undefined : f64Values(outputs.displacements);
  const mma = outputs.mma === undefined ? undefined : f64Values(outputs.mma);
  return {
    design: new Float64Array(copy.buffer),
    ...(displacements === undefined ? {} : { displacements }),
    ...(outputs.state === undefined ? {} : { state: outputs.state.toString('utf8') }),
    ...(mma === undefined ? {} : { mma }),
    iterations,
    history,
  };
}
