/** Document extension of the foundations slice: validation, derived body ids, restore on load and re-derivation of the bodies whenever the foundations, equipment or ports change (L8). */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { foundationEntityIds, withFoundationEntities } from './entities';
import { findEquipment } from '../ports/model';
import { getFoundations, withFoundations } from './model';
import { foundationErrors } from './validate';

const rawFoundations = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['foundations'] : undefined);

/** `doc` without the foundations whose equipment existed in `previous` and is gone (deleting equipment removes its foundation: no orphan record). */
function withoutDeletedEquipment(previous: CadDocument, doc: CadDocument): { document: CadDocument; removed: string[] } {
  const slice = getFoundations(doc);
  const removed = slice.foundationOrder.filter((id) => findEquipment(previous, id) !== undefined && findEquipment(doc, id) === undefined);
  if (removed.length === 0) return { document: doc, removed };
  const gone = new Set(removed);
  const foundations = Object.fromEntries(Object.entries(slice.foundations).filter(([id]) => !gone.has(id)));
  return {
    document: withFoundations(doc, { ...slice, foundations, foundationOrder: slice.foundationOrder.filter((id) => !gone.has(id)) }),
    removed,
  };
}

function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  if (getFoundations(previous).foundationOrder.length === 0 && getFoundations(next).foundationOrder.length === 0) return quiet;
  const inputs = (doc: CadDocument): readonly unknown[] => [doc.systems?.foundations, doc.building, doc.systems?.ports];
  const [before, after] = [inputs(previous), inputs(next)];
  if (before.every((value, k) => value === after[k])) return quiet;
  const { document: kept, removed } = withoutDeletedEquipment(previous, next);
  const document = withFoundationEntities(kept);
  if (document === next) return quiet;
  const changed = [...new Set([...foundationEntityIds(next), ...foundationEntityIds(document)])].filter(
    (id) => JSON.stringify(next.entities[id]) !== JSON.stringify(document.entities[id]),
  );
  const notes = [
    ...(removed.length === 0 ? [] : [`foundations: removed the foundation of deleted equipment ${removed.join(', ')}.`]),
    ...(changed.length === 0 ? [] : [`foundations: re-derived ${changed.length} foundation body(ies).`]),
  ];
  return { document, notes, affected: changed };
}

export const foundationsDocument: DocumentExtension = {
  validate: (raw) => foundationErrors(rawFoundations(raw)),
  derivedEntityIds: (doc) => foundationEntityIds(doc),
  reconcile,
  restore: (raw) => {
    const saved = rawFoundations(raw);
    if (saved === undefined || foundationErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order'])) return raw;
    try {
      return withFoundationEntities(raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Foundation bodies change only through re-derivation; a direct edit is refused. */
export const foundationsDerivationGuard: DerivationGuard = {
  domain: 'foundations',
  check(previous: CadDocument, next: CadDocument) {
    if (next.entities === previous.entities || getFoundations(previous).foundationOrder.length === 0) return null;
    const edited = [...foundationEntityIds(previous)].filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    if (edited.length === 0 || withFoundationEntities(next) === next) return null;
    return `it would edit the derived geometry of foundation body(ies) ${edited.slice(0, 5).join(', ')}. Foundations change through add_equipment_foundation and follow their equipment; derived geometry is read-only.`;
  },
};
