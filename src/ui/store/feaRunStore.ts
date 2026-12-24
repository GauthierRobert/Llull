// The mesh / solve runs in progress or just ended, per analysis case: kept outside the panel, so another panel can be opened meanwhile.

import { onDocumentReplaced } from './documentReplaced';
import { create } from 'zustand';

export type FeaRunTool = 'fea_mesh' | 'fea_solve';

export type FeaRunState =
  | { readonly status: 'idle' }
  | { readonly status: 'running'; readonly tool: FeaRunTool; readonly startedAt: number; readonly stopping: boolean }
  | { readonly status: 'done'; readonly summary: string }
  | { readonly status: 'stopped' }
  | { readonly status: 'failed'; readonly tool: FeaRunTool; readonly summary: string; readonly remediation: string };

interface FeaRunStoreState {
  runs: Readonly<Record<string, FeaRunState>>;
  setRun(analysisId: string, run: FeaRunState): void;
}

export const IDLE_RUN: FeaRunState = { status: 'idle' };

export const useFeaRunStore = create<FeaRunStoreState>()((set) => ({
  runs: {},
  setRun: (analysisId, run) => set((state) => ({ runs: { ...state.runs, [analysisId]: run } })),
}));

onDocumentReplaced(() => useFeaRunStore.setState({ runs: {} }));
