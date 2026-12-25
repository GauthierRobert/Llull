// Commit one dimension of an entity's creating step through edit_step_params (the parametric path), then re-select the entity:
// replay clears the selection, and step-scoped ids let the same entity be selected again to keep editing.

import { useCallback } from 'react';
import { boundsExtent, entityBoundsInDoc } from '@core/geometry/bounds';
import { zoomToFit } from '@ui/actions/viewActions';
import { useStore } from '@ui/store';
import { useDispatchThen } from '@ui/hooks/useDispatchThen';
import { type LensDimension, type LensTarget, withDimension } from '@ui/viewport/3d/lensDimensions';

/** Largest size of the entity; 0 when it is gone. */
function extentOf(entityId: string): number {
  const { document } = useStore.getState();
  const entity = document.entities[entityId];
  return entity === undefined ? 0 : boundsExtent(entityBoundsInDoc(document, entity));
}

/** The camera would end up inside the part, or the part would be a speck. */
const outgrewView = (before: number, after: number): boolean => before > 0 && after > 0 && (after > before * 2 || after < before / 4);

export function useStepDimensionEdit(
  entityId: string,
  onRefused: (summary: string) => void,
): (target: LensTarget, dimension: LensDimension, value: number) => void {
  const dispatchThen = useDispatchThen();
  const select = useStore((s) => s.select);
  return useCallback(
    (target, dimension, value) => {
      const before = extentOf(entityId);
      dispatchThen(
        'edit_step_params',
        { stepId: target.stepId, params: withDimension(target, dimension, value) },
        () => {
          if (entityId in useStore.getState().document.entities) select([entityId]);
          if (outgrewView(before, extentOf(entityId))) zoomToFit();
        },
        onRefused,
      );
    },
    [dispatchThen, entityId, onRefused, select],
  );
}
