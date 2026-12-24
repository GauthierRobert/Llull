/**
 * The FE runs of this host process, so `fea_stop` can end them (the counterpart of `cfd_stop`): a stopped run's engine (llull-mesh, llull-compute,
 * CalculiX) is killed through the run's abort signal, nothing is recorded, and the interrupted call answers its cancellation code.
 */

import type { FeaHost, FeaToolResult } from '@protocol/index';
import { feaFailure } from './feaCommon';

/** The interrupted call's error code, per tool. */
const CANCEL_CODE = {
  fea_mesh: 'FEA_MESH_CANCELLED',
  fea_solve: 'FEA_SOLVE_CANCELLED',
  run_convergence_study: 'FEA_STUDY_CANCELLED',
  am_calibrate_inherent_strain: 'PRC_CALIBRATION_CANCELLED',
} as const;

export type FeaRunTool = keyof typeof CANCEL_CODE;

interface Run {
  readonly tool: FeaRunTool;
  readonly analysisId: string;
  readonly startedAt: number;
  readonly stop: AbortController;
}

const running = new Set<Run>();

const described = ({ tool, analysisId, startedAt }: Run): Omit<Run, 'stop'> => ({ tool, analysisId, startedAt });

/** The answer of a run whose caller left before it could start. */
export const cancelledRun = (tool: FeaRunTool, analysisId: string): FeaToolResult =>
  feaFailure(tool, CANCEL_CODE[tool], `'${analysisId}' was cancelled while it waited for another FE run to end`, [analysisId]);

/** Runs `body` with a host whose signal also fires on `fea_stop` of the case, and which records nothing once stopped. */
export async function stoppableRun(
  tool: FeaRunTool,
  analysisId: string,
  host: FeaHost,
  body: (host: FeaHost) => Promise<FeaToolResult>,
): Promise<FeaToolResult> {
  const run: Run = { tool, analysisId, startedAt: Date.now(), stop: new AbortController() };
  const stopped = (): boolean => run.stop.signal.aborted;
  const interrupted = (): FeaToolResult =>
    feaFailure(tool, CANCEL_CODE[tool], `'${analysisId}' was stopped by fea_stop: the process tree was killed and nothing was recorded`, [
      analysisId,
    ]);
  running.add(run);
  try {
    const result = await body({
      ...host,
      signal: host.signal === undefined ? run.stop.signal : AbortSignal.any([host.signal, run.stop.signal]),
      applyCommand: (name, params) => (stopped() ? interrupted() : host.applyCommand(name, params)),
    });
    return stopped() && result.isError ? interrupted() : result;
  } catch (error) {
    if (stopped()) return interrupted();
    throw error;
  } finally {
    running.delete(run);
  }
}

/** `fea_stop`. @failure nothing of the case runs in this host -> FEA_NOT_RUNNING (nothing changes; data.running lists what does) */
export function stopFeaRuns(analysisId: string): FeaToolResult {
  const stopped = [...running].filter((run) => run.analysisId === analysisId && !run.stop.signal.aborted);
  if (stopped.length === 0) {
    const others = [...running].filter((run) => !run.stop.signal.aborted).map(described);
    const list = [...new Set(others.map((run) => run.analysisId))].join(', ');
    return {
      ...feaFailure(
        'fea_stop',
        'FEA_NOT_RUNNING',
        `nothing of '${analysisId}' is running in this host${list === '' ? '' : ` (running: ${list})`}`,
        [analysisId],
      ),
      data: { code: 'FEA_NOT_RUNNING', running: others },
    };
  }
  for (const run of stopped) run.stop.abort();
  return {
    summary: `fea_stop: stopped ${stopped.map((run) => run.tool).join(', ')} of ${analysisId} (process tree killed); nothing was recorded.`,
    affected: [],
    isError: false,
    data: { analysisId, stopped: stopped.map(described) },
  };
}
