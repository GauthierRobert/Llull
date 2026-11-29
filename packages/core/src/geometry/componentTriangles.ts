/**
 * Component-space triangles of an instance-array prototype (VIS1 clash narrow phase): the tessellation of the component's 3D solids as one flat list.
 * @invariant null when the component is missing, has no triangulable solid, nests an instance or holds a sheet, or exceeds `maxTriangles`; the caller then keeps box fidelity
 */

import type { CadDocument } from '../model/types';
import { is3D } from '../model/types';
import { isSheet } from '../model/curveKinds';
import { solidTriangles } from './solidTriangles';

/** Flat triangle soup: 9 numbers per triangle (ax ay az bx by bz cx cy cz). */
export function componentTriangles(doc: CadDocument, componentId: string, maxTriangles: number): Float64Array | null {
  const component = Object.hasOwn(doc.components, componentId) ? doc.components[componentId] : undefined;
  if (component === undefined) return null;
  const values: number[] = [];
  for (const id of component.order) {
    const child = component.entities[id];
    if (child === undefined) continue;
    if (isSheet(child)) return null;
    if (!is3D(child)) continue;
    if (child.kind === 'instance') return null;
    for (const triangle of solidTriangles(child)) {
      if (values.length >= maxTriangles * 9) return null;
      for (const vertex of triangle) values.push(vertex[0], vertex[1], vertex[2]);
    }
  }
  return values.length === 0 ? null : Float64Array.from(values);
}
