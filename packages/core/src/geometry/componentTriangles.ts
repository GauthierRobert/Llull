/**
 * Component-space triangles of an instance-array prototype (VIS1 clash narrow phase): the tessellation of the component's 3D solids, one range per solid.
 * @invariant null when the component is missing, has no triangulable solid, nests an instance or holds a sheet, or exceeds `maxTriangles`; the caller then keeps box fidelity.
 *   A stored mesh larger than the cap is refused before it is tessellated; a parametric solid is tessellated first and then counted (its triangle count is bounded by its segment parameters, so the work is small)
 */

import type { CadDocument } from '../model/types';
import { is3D } from '../model/types';
import { isSheet } from '../model/curveKinds';
import { solidTriangles } from './solidTriangles';

/** Triangle soup of a prototype: 9 numbers per triangle (ax ay az bx by bz cx cy cz) and the end triangle index of each solid (ascending, last = count). */
export interface ComponentMesh {
  readonly triangles: Float64Array;
  readonly solidEnds: readonly number[];
}

export function componentTriangles(doc: CadDocument, componentId: string, maxTriangles: number): ComponentMesh | null {
  const component = Object.hasOwn(doc.components, componentId) ? doc.components[componentId] : undefined;
  if (component === undefined) return null;
  const values: number[] = [];
  const solidEnds: number[] = [];
  for (const id of component.order) {
    const child = component.entities[id];
    if (child === undefined) continue;
    if (isSheet(child)) return null;
    if (!is3D(child)) continue;
    if (child.kind === 'instance') return null;
    if (child.kind === 'mesh' && child.mesh.indices.length / 3 > maxTriangles - values.length / 9) return null;
    const triangles = solidTriangles(child);
    if (triangles.length === 0) continue;
    if (values.length / 9 + triangles.length > maxTriangles) return null;
    for (const triangle of triangles) for (const vertex of triangle) values.push(vertex[0], vertex[1], vertex[2]);
    solidEnds.push(values.length / 9);
  }
  return values.length === 0 ? null : { triangles: Float64Array.from(values), solidEnds };
}
