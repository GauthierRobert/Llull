// Runs the mesher / solver host tools (`fea_mesh`, `fea_solve`: server-side transports, not document commands) one after the other
// and reports where the run stands. The mesh and the results reach the document through the transports' own records, over the live stream.

import { useEffect, useRef, useState } from 'react';
import { useStore } from '@ui/store';
import { postExchange } from '@ui/store/serverCommands';
import { errorMessage } from '@lib/errorMessage';
import type { FeaRunTool } from './analysisWorkflow';

type FeaRunState =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly tool: FeaRunTool; readonly elapsedS: number }
  | { readonly status: 'done'; readonly summary: string }
  | { readonly status: 'failed'; readonly tool: FeaRunTool; readonly summary: string; readonly remediation: string };

interface FeaRun {
  readonly state: FeaRunState;
  /** Why a run cannot start; null when it can. */
  readonly disabledReason: string | null;
  start(tools: readonly FeaRunTool[]): void;
}

const OFFLINE = 'Meshing and solving run in the llull backend: open the desktop app to run them. Offline, only the set-up can be edited.';

export const FEA_TOOL_LABEL: Readonly<Record<FeaRunTool, string>> = { fea_mesh: 'Meshing', fea_solve: 'Solving' };

/** `analysisId` changes reset the state: a run belongs to one case. */
export function useFeaRun(analysisId: string): FeaRun {
  const online = useStore((s) => s.liveStatus === 'connected');
  const [held, setHeld] = useState<{ analysisId: string; value: FeaRunState }>({ analysisId, value: { status: 'idle' } });
  const startedAt = useRef(0);
  const state: FeaRunState = held.analysisId === analysisId ? held.value : { status: 'idle' };
  const running = state.status === 'running';

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => {
      setHeld((previous) =>
        previous.value.status === 'running'
          ? { ...previous, value: { ...previous.value, elapsedS: Math.round((Date.now() - startedAt.current) / 1000) } }
          : previous,
      );
    }, 1000);
    return () => clearInterval(timer);
  }, [running]);

  const start = (tools: readonly FeaRunTool[]): void => {
    startedAt.current = Date.now();
    const settle = (value: FeaRunState): void => setHeld({ analysisId, value });
    const run = async (): Promise<void> => {
      let summary = '';
      for (const tool of tools) {
        settle({ status: 'running', tool, elapsedS: Math.round((Date.now() - startedAt.current) / 1000) });
        try {
          const response = await postExchange(tool, { analysisId });
          if (response.isError) {
            settle({ status: 'failed', tool, summary: response.summary, remediation: response.error?.remediation ?? '' });
            return;
          }
          summary = response.summary;
        } catch (err) {
          settle({ status: 'failed', tool, summary: errorMessage(err), remediation: '' });
          return;
        }
      }
      settle({ status: 'done', summary });
    };
    void run();
  };

  return { state, disabledReason: running ? 'A run is in progress.' : online ? null : OFFLINE, start };
}
