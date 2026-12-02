/**
 * 05 loads and supports of a mesh study as nodal forces and fixed dofs (UNSTRUCTURED_SPEC §5): the native job sees nodal forces only, so a face
 * pressure is integrated here with the element shape functions. Dof of node index `n`, component `c` (0 = x) is `3 n + c`.
 */

import type { FeaConstraint } from '@core/model/analysis';
import { TET_FACES } from '../decks/loadDistribution';
import type { Vec3 } from '@core/model/vectors';
import { add3, cross3, dot3, scale3, sub3 } from '@lib/vec3';
import type { MeshDomain } from './meshDomain';
import { get, pointAt } from './meshMath';

/** Mid-edge slot (0-based, within the element's node list) of the corner pair (i, j) of a C3D10. */
const MID_SLOT: Readonly<Record<string, number>> = { '01': 4, '12': 5, '02': 6, '03': 7, '13': 8, '23': 9 };
const midSlot = (i: number, j: number): number => MID_SLOT[i < j ? `${i}${j}` : `${j}${i}`] ?? Number.NaN;

export type NodalForce = readonly [node: number, component: number, value: number];

/**
 * Nodal forces of the pressure `value` (positive pushes INTO the material) on face `face` (CalculiX label, 1-based) of element `element`: the face area
 * times the inward normal, a linear face gives each corner a third, a quadratic face its three mid-edge nodes a third each (integration of the shape
 * functions of a straight-sided face).
 * @failure a label outside 1..4 -> an empty list
 */
export function pressureForces(domain: MeshDomain, element: number, face: number, value: number): NodalForce[] {
  const corners = TET_FACES[face - 1];
  if (corners === undefined) return [];
  const slot = (k: number): number => get(domain.elements, domain.nodesPerElement * element + k);
  const [a, b, c] = corners.map((k) => pointAt(domain.nodes, slot(k))) as [Vec3, Vec3, Vec3];
  const cross = cross3(sub3(b, a), sub3(c, a));
  const centre = pointAt(domain.centroids, element);
  const faceCentre = scale3(add3(add3(a, b), c), 1 / 3);
  const sign = dot3(cross, sub3(faceCentre, centre)) >= 0 ? 1 : -1;
  const carriers =
    domain.elementType === 'C3D10'
      ? [midSlot(corners[0], corners[1]), midSlot(corners[1], corners[2]), midSlot(corners[2], corners[0])]
      : [corners[0], corners[1], corners[2]];
  const forces: NodalForce[] = [];
  for (const carrier of carriers)
    for (let k = 0; k < 3; k += 1) forces.push([slot(carrier), k, (-sign * 0.5 * value * cross[k as 0 | 1 | 2]) / 3]);
  return forces;
}

/** Fixed components (0..2) a constraint imposes on its nodes, or an explanation when the mesh job cannot express it. */
export function constrainedComponents(constraint: FeaConstraint, symmetryAxis: number | null): number[] | string {
  if (constraint.kind === 'fixed' || constraint.kind === 'pinned') return [0, 1, 2];
  if (constraint.kind === 'symmetry')
    return symmetryAxis === null ? `symmetry constraint '${constraint.id}' is not an axis-aligned plane in the mesh` : [symmetryAxis];
  const components: number[] = [];
  for (const [name, value] of Object.entries(constraint.dofs ?? {})) {
    const axis = ['ux', 'uy', 'uz'].indexOf(name);
    if (axis < 0) return `constraint '${constraint.id}': solid elements have no rotational dof '${name}'`;
    if (value !== 0) return `constraint '${constraint.id}': a non-zero prescribed displacement (${name} = ${value}) is not supported`;
    components.push(axis);
  }
  return components;
}
