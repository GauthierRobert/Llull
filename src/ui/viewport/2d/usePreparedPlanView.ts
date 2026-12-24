// Projects the 2D technical view ahead of its first use: on a large model, once the document has rested for a moment while the 3D view is
// shown. The worker does the work; the switch to 2D then finds the drawing ready (or on its way) and does not start from nothing.

import { useEffect } from 'react';
import { useStore, useViewportStore } from '@ui/store';
import { planSolids, visiblePlanEntities } from '@ui/viewModel/planEntities';
import { useSectionCutDepth } from './sectionCut';
import { technicalViewClient } from './technicalViewClient';
import { WORKER_MIN_SOLIDS } from './useTechnicalViewDrawings';

const REST_MS = 1500;

/** `idle` = the 2D view is not on screen (it asks for its own drawing when it is). */
export function usePreparedPlanView(idle: boolean): void {
  const order = useStore((s) => s.document.order);
  const entities = useStore((s) => s.document.entities);
  const layers = useStore((s) => s.document.layers);
  const components = useStore((s) => s.document.components);
  const hiddenLayerIds = useViewportStore((s) => s.hiddenLayerIds);
  const hiddenEntityIds = useViewportStore((s) => s.hiddenEntityIds);
  const cutDepth = useSectionCutDepth();

  useEffect(() => {
    if (!idle || order.length < WORKER_MIN_SOLIDS) return undefined;
    const rested = setTimeout(() => {
      const solids = planSolids(visiblePlanEntities({ order, entities, layers }, hiddenLayerIds, hiddenEntityIds));
      const job = { components, solids, cutDepth };
      if (solids.length >= WORKER_MIN_SOLIDS && technicalViewClient.ready(job) === null) technicalViewClient.request(job, () => undefined);
    }, REST_MS);
    return () => clearTimeout(rested);
  }, [idle, order, entities, layers, components, hiddenLayerIds, hiddenEntityIds, cutDepth]);
}
