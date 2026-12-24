// Default reference quantities of a flow case: the frontal area and the length of the box around the solids, seen along the flow (+X).
// They only scale the coefficients (Cd, Cl), never the computed forces; the form shows them and the user can type others.

import { entityBoundsInDoc, mergeBounds } from '@core/geometry/bounds';
import { toMetres } from '@core/model/units';
import type { CadDocument, EntityId } from '@core/model/types';

export interface FlowReference {
  readonly areaM2: number;
  readonly lengthM: number;
}

/** null when nothing is selected or the solids have no thickness. */
export function boxReference(doc: CadDocument, entityIds: readonly EntityId[]): FlowReference | null {
  const [first, ...rest] = entityIds.flatMap((id) => doc.entities[id] ?? []);
  if (first === undefined) return null;
  const { min, max } = rest.reduce((all, entity) => mergeBounds(all, entityBoundsInDoc(doc, entity)), entityBoundsInDoc(doc, first));
  const side = (axis: 0 | 1 | 2): number => toMetres(doc, max[axis] - min[axis]);
  const areaM2 = side(1) * side(2);
  const lengthM = side(0);
  return areaM2 > 0 && lengthM > 0 ? { areaM2, lengthM } : null;
}
