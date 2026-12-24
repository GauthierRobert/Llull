// The bodies the Flow overlay draws itself, coloured by the result: their own meshes step aside, or the finer CAD surface would cover the colours.

import type { EntityId } from '@core/model/types';
import { useStore } from '@ui/store';
import { useFlowViewStore } from '@ui/store/flowViewStore';

const NONE: readonly EntityId[] = [];

export function useFlowCoveredIds(): readonly EntityId[] {
  const caseId = useFlowViewStore((s) => (s.showSurface && s.surface.status === 'ready' ? s.caseId : null));
  return useStore((s) => (caseId === null ? NONE : (s.document.cfd?.cases[caseId]?.entityIds ?? NONE)));
}

/** Whether any flow layer is drawn: the ground grid steps aside, or its lines cross the slice below the ground. */
export function useFlowDrawn(): boolean {
  return useFlowViewStore(
    (s) =>
      (s.showSlice && s.slice.status === 'ready') ||
      (s.showStreamlines && s.streamlines.status === 'ready') ||
      (s.showSurface && s.surface.status === 'ready'),
  );
}
