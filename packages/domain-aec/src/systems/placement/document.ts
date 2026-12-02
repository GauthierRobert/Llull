/** Document extension of the placement slice: validation, and re-evaluation of the constrained equipment whenever its reference moves (L8). */

import type { CadDocument } from '@core/model/types';
import type { DocumentExtension } from '@core/plugins/plugin';
import { appendAll } from '@lib/appendAll';
import { isRecord } from '@lib/isRecord';
import { commitBuilding } from '../../building/evaluate/evaluateElements';
import { getBuilding, withElement } from '../../building/model';
import { findEquipment } from '../ports/model';
import { getPlacement, withPlacement } from './model';
import { resolveReference, targetOf } from './resolve';
import { placementErrors } from './validate';

const TOLERANCE = 1e-9;

/**
 * Constraint ids with every constraint after the one whose equipment it reads (depth-first over equipment / port references); `cyclic` are the constraints that close a
 * reference cycle (a back-edge): they are released, never iterated.
 */
function dependencyOrder(slice: ReturnType<typeof getPlacement>): { ordered: string[]; cyclic: string[] } {
  const ordered: string[] = [];
  const cyclic: string[] = [];
  const seen = new Set<string>();
  const onStack = new Set<string>();
  const visit = (id: string): void => {
    if (seen.has(id)) return;
    seen.add(id);
    onStack.add(id);
    const constraint = Object.hasOwn(slice.constraints, id) ? slice.constraints[id] : undefined;
    if (constraint !== undefined && (constraint.reference.kind === 'equipment' || constraint.reference.kind === 'port')) {
      const next = constraint.reference.equipmentId;
      if (onStack.has(next)) cyclic.push(id);
      else visit(next);
    }
    onStack.delete(id);
    if (constraint !== undefined && !cyclic.includes(id)) ordered.push(id);
  };
  for (const id of slice.constraintOrder) visit(id);
  return { ordered, cyclic };
}

/**
 * Re-places every constrained equipment whose reference point changed between `previous` and `next`; constraints of deleted equipment or deleted references are released.
 * Constraints are evaluated in dependency order, repeated until nothing moves, on the progressively updated document.
 */
function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  const slice = getPlacement(next);
  if (slice.constraintOrder.length === 0) return quiet;
  const inputs = (doc: CadDocument): readonly unknown[] => [
    doc.systems?.placement,
    doc.building,
    doc.systems?.ports,
    doc.systems?.coordinates,
  ];
  if (inputs(previous).every((value, k) => value === inputs(next)[k])) return quiet;
  let doc = next;
  const notes: string[] = [];
  const affected: string[] = [];
  const released: string[] = [];
  // dependency order (a reference is placed before the equipment that reads it), repeated until nothing moves: the order of creation does not matter
  for (let pass = 0; pass <= slice.constraintOrder.length; pass++) {
    let moved = false;
    const { ordered, cyclic } = dependencyOrder(getPlacement(doc));
    for (const id of cyclic.filter((candidate) => !released.includes(candidate))) {
      released.push(id);
      notes.push(`placement: released the constraint of ${id}, its reference chain is a cycle`);
    }
    for (const id of ordered.filter((candidate) => !released.includes(candidate))) {
      const constraint = getPlacement(doc).constraints[id];
      const element = findEquipment(doc, id);
      if (constraint === undefined || element === undefined) {
        released.push(id);
        notes.push(`placement: released the constraint of deleted equipment ${id}`);
        continue;
      }
      const target = targetOf(doc, constraint);
      if (target === null) {
        if (resolveReference(previous, constraint.reference) !== null) {
          released.push(id);
          notes.push(`placement: released ${element.mark}, its reference is gone`);
        }
        continue;
      }
      const before = targetOf(previous, constraint);
      const referenceMoved = before === null || Math.hypot(before[0] - target[0], before[1] - target[1]) > TOLERANCE;
      if (!referenceMoved || Math.hypot(element.location[0] - target[0], element.location[1] - target[1]) <= TOLERANCE) continue;
      doc = commitBuilding(doc, withElement(getBuilding(doc), { ...element, location: [target[0], target[1]] }), [id], '').document;
      notes.push(`placement: ${element.mark} follows its reference to [${target.map((value) => +value.toFixed(6)).join(', ')}]`);
      if (!affected.includes(id)) affected.push(id);
      moved = true;
    }
    if (!moved) break;
  }
  if (released.length > 0) {
    const current = getPlacement(doc);
    const gone = new Set(released);
    doc = withPlacement(doc, {
      ...current,
      constraints: Object.fromEntries(Object.entries(current.constraints).filter(([id]) => !gone.has(id))),
      constraintOrder: current.constraintOrder.filter((id) => !gone.has(id)),
    });
    appendAll(affected, released);
  }
  return doc === next ? quiet : { document: doc, notes, affected };
}

export const placementDocument: DocumentExtension = {
  validate: (raw) => placementErrors(isRecord(raw['systems']) ? raw['systems']['placement'] : undefined),
  derivedEntityIds: () => new Set(),
  reconcile,
  restore: (raw) => raw,
};
