// Runs the mesher / solver host tools (`fea_mesh`, `fea_solve`: server-side transports, not document commands) one after the other
// and reports where the run stands. The mesh and the results reach the document through the transports' own records, over the live stream.

import { onDocumentReplaced } from '@ui/store/documentReplaced';
import { useEffect, useReducer } from 'react';
import { useStore } from '@ui/store';
import { IDLE_RUN, useFeaRunStore, type FeaRunState, type FeaRunTool } from '@ui/store/feaRunStore';
import { postExchange } from '@ui/store/serverCommands';
import { errorMessage } from '@lib/errorMessage';

interface FeaRun {
  readonly state: FeaRunState;
  /** Seconds since the run started; 0 when nothing runs. */
  readonly elapsedS: number;
  /** Why a run cannot start; null when it can. */
  readonly disabledReason: string | null;
  start(tools: readonly FeaRunTool[]): void;
  /** Kills the run: nothing of the interrupted step is recorded. */
  stop(): void;
}

const OFFLINE = 'Meshing and solving run in the llull backend: open the desktop app to run them. Offline, only the set-up can be edited.';

export const FEA_TOOL_LABEL: Readonly<Record<FeaRunTool, string>> = { fea_mesh: 'Meshing', fea_solve: 'Solving' };

const runOf = (analysisId: string): FeaRunState => useFeaRunStore.getState().runs[analysisId] ?? IDLE_RUN;

const isStopping = (analysisId: string): boolean => {
  const run = runOf(analysisId);
  return run.status === 'running' && run.stopping;
};

/** Runs the tools in order. Opening another document ends the run: it is stopped, and says nothing about the case now under this id. */
async function runTools(analysisId: string, tools: readonly FeaRunTool[]): Promise<void> {
  let replaced = false;
  const unsubscribe = onDocumentReplaced(() => {
    if (replaced) return;
    replaced = true;
    // A refused stop changes nothing here: the run is already forgotten.
    postExchange('fea_stop', { analysisId }).catch(() => undefined);
  });
  const setRun = (run: FeaRunState): void => {
    if (!replaced) useFeaRunStore.getState().setRun(analysisId, run);
  };
  try {
    setRun(await runInOrder(analysisId, tools, setRun, () => replaced));
  } finally {
    unsubscribe();
  }
}

async function runInOrder(
  analysisId: string,
  tools: readonly FeaRunTool[],
  report: (run: FeaRunState) => void,
  isAbandoned: () => boolean,
): Promise<FeaRunState> {
  const startedAt = Date.now();
  let summary = '';
  for (const tool of tools) {
    if (isAbandoned()) return { status: 'stopped' };
    report({ status: 'running', tool, startedAt, stopping: false });
    try {
      const response = await postExchange(tool, { analysisId });
      // Asked to stop: no further step. A last step that finished first is a finished run.
      if (isStopping(analysisId) && (response.isError || tool !== tools.at(-1))) return { status: 'stopped' };
      if (response.isError) return { status: 'failed', tool, summary: response.summary, remediation: response.error?.remediation ?? '' };
      summary = response.summary;
    } catch (err) {
      return { status: 'failed', tool, summary: errorMessage(err), remediation: '' };
    }
  }
  return { status: 'done', summary };
}

export function useFeaRun(analysisId: string): FeaRun {
  const online = useStore((s) => s.liveStatus === 'connected');
  const state = useFeaRunStore((s) => s.runs[analysisId] ?? IDLE_RUN);
  const running = state.status === 'running';

  // A tick per second re-renders the elapsed time; the time itself comes from the stored start.
  const [, tick] = useReducer((count: number) => count + 1, 0);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [running]);

  const stop = (): void => {
    const run = runOf(analysisId);
    if (run.status !== 'running') return;
    const { setRun } = useFeaRunStore.getState();
    setRun(analysisId, { ...run, stopping: true });
    // A refused stop leaves the run going: show it as running again.
    const resume = (): void => {
      const current = runOf(analysisId);
      if (current.status === 'running') setRun(analysisId, { ...current, stopping: false });
    };
    void postExchange('fea_stop', { analysisId }).then((response) => {
      if (response.isError) resume();
    }, resume);
  };

  return {
    state,
    elapsedS: running ? Math.max(0, Math.round((Date.now() - state.startedAt) / 1000)) : 0,
    disabledReason: running ? 'A run is in progress.' : online ? null : OFFLINE,
    start: (tools) => void runTools(analysisId, tools),
    stop,
  };
}
