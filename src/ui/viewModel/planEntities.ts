// What the 2D view draws of a document: read by the view itself and by the projection prepared ahead of it, so both name the same solids.

import { type CadDocument, type Entity, is2D } from '@core/model/types';
import { isSceneObject } from '@core/model/sceneKinds';
import { isEntityVisible } from './entityVisibility';

/** Visible entities in document order, without the building annotations (BuildingPlan2D draws them per level). */
export function visiblePlanEntities(
  { order, entities, layers }: Pick<CadDocument, 'order' | 'entities' | 'layers'>,
  hiddenLayerIds: ReadonlySet<string>,
  hiddenEntityIds: ReadonlySet<string>,
): Entity[] {
  return order.flatMap((id) => {
    const entity = entities[id];
    if (!entity || entity.tags?.includes('bim') === true) return [];
    return isEntityVisible(entity, layers, hiddenLayerIds, hiddenEntityIds) ? [entity] : [];
  });
}

/** The solids among them: projected together as one technical top view. */
export function planSolids(visible: ReadonlyArray<Entity>): Entity[] {
  return visible.filter((entity) => !is2D(entity) && !isSceneObject(entity));
}
