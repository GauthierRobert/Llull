/**
 * The 3D solids a component draws in its own frame, nested instances expanded (an instance-array prototype that itself contains instances).
 * @invariant a plain solid child is returned as is; an instance child becomes the solids of its component baked through the instance placement
 *   (`expandInstance`), recursively up to `MAX_COMPONENT_NESTING`; a nested instance's material fills the solids that have none; 2D shapes,
 *   missing components and cycles past the depth limit yield nothing
 */

import { type CadDocument, type Entity, is3D } from '../model/types';
import { expandInstance } from './instanceExpansion';

const MAX_COMPONENT_NESTING = 8;

function solidsOf(entities: readonly Entity[], doc: Pick<CadDocument, 'components'>, depth: number): Entity[] {
  const solids: Entity[] = [];
  for (const child of entities) {
    if (child.kind !== 'instance') {
      if (is3D(child)) solids.push(child);
      continue;
    }
    const component = Object.hasOwn(doc.components, child.componentId) ? doc.components[child.componentId] : undefined;
    if (component === undefined || depth >= MAX_COMPONENT_NESTING) continue;
    const inherited = expandInstance(child, component).map((part) =>
      child.materialId === undefined || part.materialId !== undefined ? part : { ...part, materialId: child.materialId },
    );
    for (const part of solidsOf(inherited, doc, depth + 1)) solids.push(part);
  }
  return solids;
}

/** Solids of component `componentId` in its frame, nested instances baked in (empty when the component is missing). */
export function componentSolids(doc: Pick<CadDocument, 'components'>, componentId: string): Entity[] {
  const component = Object.hasOwn(doc.components, componentId) ? doc.components[componentId] : undefined;
  if (component === undefined) return [];
  const children = component.order.map((id) => component.entities[id]).filter((child): child is Entity => child !== undefined);
  return solidsOf(children, doc, 0);
}
