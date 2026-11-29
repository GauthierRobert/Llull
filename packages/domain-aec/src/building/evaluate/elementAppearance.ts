/** Carries an element's visual appearance onto the entities it generates (architecture L8: the element is the source of truth). */

import type { Entity } from '@core/model/types';
import { is2D } from '@core/model/types';
import { isCurve3D } from '@core/model/curveKinds';
import type { BuildingElement } from '../types';

/**
 * @invariant entities without a surface (2D shapes, 3D curves) are returned as they are; a surface entity gets `appearance` and its base colour
 * @invariant an element without an appearance returns `entities` itself
 */
export function withElementAppearance(element: BuildingElement, entities: Entity[]): Entity[] {
  const appearance = element.appearance;
  if (appearance === undefined) return entities;
  const color = appearance.baseColor?.value;
  return entities.map((entity) =>
    is2D(entity) || isCurve3D(entity) ? entity : { ...entity, appearance, ...(color !== undefined ? { color } : {}) },
  );
}
