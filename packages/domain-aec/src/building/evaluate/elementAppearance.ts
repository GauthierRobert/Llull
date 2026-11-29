/** Carries an element's visual appearance onto the entities it generates (architecture L8: the element is the source of truth). */

import type { Appearance } from '@core/model/appearance';
import { libraryAppearance } from '@core/model/appearanceLibrary';
import type { Entity } from '@core/model/types';
import { is2D } from '@core/model/types';
import { isCurve3D } from '@core/model/curveKinds';
import type { BuildingElement, ElementAppearance } from '../types';

/** The library entry of `stored` (tinted by its colour) as the appearance the solids wear, or undefined for an unknown library id. */
export function resolveElementAppearance(stored: ElementAppearance): Appearance | undefined {
  const entry = libraryAppearance(stored.libraryId);
  if (entry === undefined) return undefined;
  return {
    ...entry.appearance,
    ...(stored.color !== undefined ? { baseColor: { ...entry.appearance.baseColor, value: stored.color } } : {}),
    libraryId: entry.id,
  };
}

/**
 * @invariant entities without a surface (2D shapes, 3D curves) are returned as they are; a surface entity gets the resolved appearance and its base colour
 * @invariant an element without a (known) appearance returns `entities` itself
 */
export function withElementAppearance(element: BuildingElement, entities: Entity[]): Entity[] {
  const appearance = element.appearance === undefined ? undefined : resolveElementAppearance(element.appearance);
  if (appearance === undefined) return entities;
  const color = appearance.baseColor?.value;
  return entities.map((entity) =>
    is2D(entity) || isCurve3D(entity) ? entity : { ...entity, appearance, ...(color !== undefined ? { color } : {}) },
  );
}
