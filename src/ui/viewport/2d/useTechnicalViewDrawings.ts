// The technical top view of the 2D viewport's solids. A small set is projected during render (instant, as before); from
// WORKER_MIN_SOLIDS solids the projection runs in the worker (technicalViewClient) and the previous drawing stays on screen until the new
// one arrives, so a plant of 11 000 solids never freezes the window when it opens or after an edit. While the 3D view is shown and the document
// rests, usePreparedPlanView projects ahead, so the first switch to 2D draws at once.

import { useEffect, useMemo, useState } from 'react';
import type { CadDocument, Entity } from '@core/model/types';
import type { EntityDrawing } from '@core/geometry/technicalView';
import { useTechnicalViewStatus } from '@ui/store/technicalViewStatusStore';
import { projectOnThread, technicalViewClient } from './technicalViewClient';

/** From this many solids the projection runs in the worker. */
export const WORKER_MIN_SOLIDS = 400;
const NONE: EntityDrawing[] = [];

export function useTechnicalViewDrawings(
  components: CadDocument['components'],
  solids: ReadonlyArray<Entity>,
  cutDepth: number | undefined,
): EntityDrawing[] {
  const inWorker = solids.length >= WORKER_MIN_SOLIDS;
  const onThread = useMemo(
    () => (inWorker ? NONE : projectOnThread({ components, solids, cutDepth })),
    [inWorker, components, solids, cutDepth],
  );
  const [fromWorker, setFromWorker] = useState<EntityDrawing[]>(
    () => (inWorker ? technicalViewClient.ready({ components, solids, cutDepth }) : null) ?? NONE,
  );
  useEffect(() => {
    if (!inWorker) return undefined;
    const status = useTechnicalViewStatus.getState();
    status.setUpdating(true);
    const cancel = technicalViewClient.request({ components, solids, cutDepth }, (drawings) => {
      setFromWorker(drawings);
      useTechnicalViewStatus.getState().setUpdating(false);
    });
    return () => {
      cancel();
      useTechnicalViewStatus.getState().setUpdating(false);
    };
  }, [inWorker, components, solids, cutDepth]);
  return inWorker ? fromWorker : onThread;
}
