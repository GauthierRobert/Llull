// What the button of a check does: opens the place, starts the picking, or runs the study.

import type { AnalysisCase } from '@core/model/analysis';
import { useLayoutStore, usePaletteStore, useStore } from '@ui/store';
import { startFacePicking } from '@ui/studies/startStudy';
import { useAnalysisViewStore } from './analysisViewStore';
import { startMeshCheck } from './meshCheckStore';
import type { FeaRunTool } from '@ui/store/feaRunStore';

export type StepAction =
  | { readonly kind: 'setup' | 'results' | 'materials' | 'support' | 'load' | 'run' | 'refine' | 'mesh-check'; readonly label: string }
  | { readonly kind: 'form'; readonly label: string; readonly command: string };

export const MESH_AND_SOLVE: readonly FeaRunTool[] = ['fea_mesh', 'fea_solve'];

/** Actions that need the backend: off while it is away or a run is in progress. */
export const needsRun = (action: StepAction): boolean => action.kind === 'run' || action.kind === 'refine' || action.kind === 'mesh-check';

/** Halved: twice the elements through every wall. The run starts once the new size is in the shared document. */
export function refineAndRun(study: AnalysisCase, start: (tools: readonly FeaRunTool[]) => void): void {
  useStore.getState().dispatch(
    'set_mesh_controls',
    { analysisId: study.id, globalSize: Number((study.mesh.globalSize / 2).toPrecision(2)) },
    {
      onResult: ({ changed }) => {
        if (changed) start(MESH_AND_SOLVE);
      },
    },
  );
}

export function runCheckAction(action: StepAction, study: AnalysisCase, start: (tools: readonly FeaRunTool[]) => void): void {
  const view = useAnalysisViewStore.getState();
  switch (action.kind) {
    case 'setup':
    case 'results':
      view.setTab(action.kind);
      return;
    case 'materials':
      useLayoutStore.getState().openPanel('materials');
      return;
    case 'support':
    case 'load':
      startFacePicking(study, action.kind);
      return;
    case 'run':
      start(MESH_AND_SOLVE);
      return;
    case 'refine':
      refineAndRun(study, start);
      return;
    case 'mesh-check':
      view.setTab('studies');
      void startMeshCheck(study);
      return;
    case 'form':
      usePaletteStore.getState().openCommand(action.command, { analysisId: study.id });
  }
}
