/** Notes of the entities a generated program leaves out or approximates (curves, sheets, scene objects, clamped subdivision settling). */

import type { CadDocument } from '../model/types';
import { settleBudgetProblem } from '../geometry/subd/settle';
import { isCurve3D, isSheet } from '../model/curveKinds';
import { isSceneObject } from '../model/sceneKinds';

/** One note per subdivision solid whose semi-sharp settling was clamped to the quad budget (its leftover sharpness is exported as infinite). */
export function settleClampNotes(doc: CadDocument): string[] {
  return doc.order.flatMap((id) => {
    const entity = doc.entities[id];
    const problem = entity?.kind === 'subdivision' ? settleBudgetProblem(entity) : null;
    return problem === null
      ? []
      : [`subdivision '${id}': DIR_SHARPNESS_BUDGET, ${problem}; exported with the leftover sharpness read as infinite.`];
  });
}

/** Lights and cameras are scene objects with no solid form: listed, never lowered. */
export function skippedSceneNote(doc: CadDocument): string[] {
  const skipped = doc.order.filter((id) => {
    const entity = doc.entities[id];
    return entity !== undefined && isSceneObject(entity);
  });
  return skipped.length === 0
    ? []
    : [`not exported to code (lights and cameras are scene objects with no geometry): ${skipped.join(', ')}.`];
}

/** Curves and surface sheets have no solid to rebuild: say so instead of dropping them silently. */
export function skippedSurfaceNote(doc: CadDocument): string[] {
  const skipped = doc.order.filter((id) => {
    const entity = doc.entities[id];
    return entity !== undefined && (isCurve3D(entity) || isSheet(entity));
  });
  return skipped.length === 0 ? [] : [`not exported to code (curves and surface sheets have no solid form): ${skipped.join(', ')}.`];
}
