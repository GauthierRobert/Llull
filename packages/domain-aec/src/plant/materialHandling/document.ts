/** Document extension of the conveyor slice: validation, derived body ids, restore on load and re-derivation of the bodies whenever the slice changes (L8). */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { materialHandlingEntityIds, withMaterialHandlingEntities } from './bodies';
import { getMaterialHandling } from './model';
import { materialHandlingErrors } from './validate';

const rawSlice = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['materialHandling'] : undefined);

function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  if (getMaterialHandling(previous) === getMaterialHandling(next)) return quiet;
  const document = withMaterialHandlingEntities(next);
  if (document === next) return quiet;
  const changed = [...new Set([...materialHandlingEntityIds(next), ...materialHandlingEntityIds(document)])].filter(
    (id) => JSON.stringify(next.entities[id]) !== JSON.stringify(document.entities[id]),
  );
  return {
    document,
    notes: changed.length === 0 ? [] : [`materialHandling: re-derived ${changed.length} conveyor / chute body(ies).`],
    affected: changed,
  };
}

export const materialHandlingDocument: DocumentExtension = {
  validate: (raw) => materialHandlingErrors(rawSlice(raw)),
  derivedEntityIds: (doc) => materialHandlingEntityIds(doc),
  reconcile,
  restore: (raw) => {
    const saved = rawSlice(raw);
    if (saved === undefined || materialHandlingErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order']))
      return raw;
    try {
      return withMaterialHandlingEntities(raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Conveyor and chute bodies change only through re-derivation; a direct edit is refused. */
export const materialHandlingDerivationGuard: DerivationGuard = {
  domain: 'materialHandling',
  check(previous: CadDocument, next: CadDocument) {
    if (next.entities === previous.entities || materialHandlingEntityIds(previous).size === 0) return null;
    const edited = [...materialHandlingEntityIds(previous)].filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    if (edited.length === 0 || withMaterialHandlingEntities(next) === next) return null;
    return `it would edit the derived geometry of conveyor / chute body(ies) ${edited.slice(0, 5).join(', ')}. Conveyors and chutes change through add_belt_conveyor, add_transfer_chute, delete_conveyor and delete_transfer_chute; derived geometry is read-only.`;
  },
};
