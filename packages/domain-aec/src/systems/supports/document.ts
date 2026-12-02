/** Document extension of the supports slice: validation, derived body ids, restore on load and re-derivation of the bodies whenever pipes, steel or supports change (L8). */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { supportEntityIds, withSupportEntities } from './entities';
import { getSupports } from './model';
import { supportsErrors } from './validate';

const rawSupports = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['supports'] : undefined);

function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const quiet = { document: next, notes: [], affected: [] };
  if (getSupports(next).supportOrder.length + getSupports(next).trapezeOrder.length === 0 && supportEntityIds(next).size === 0)
    return quiet;
  const inputs = (doc: CadDocument): readonly unknown[] => [
    doc.systems?.supports,
    doc.plant?.piping,
    doc.plant?.spec,
    doc.building,
    doc.systems?.coordinates,
    doc.systems?.hvac,
    doc.systems?.electrical,
  ];
  const [before, after] = [inputs(previous), inputs(next)];
  if (before.every((value, k) => value === after[k])) return quiet;
  const document = withSupportEntities(next);
  if (document === next) return quiet;
  const changed = [...new Set([...supportEntityIds(next), ...supportEntityIds(document)])].filter(
    (id) => JSON.stringify(next.entities[id]) !== JSON.stringify(document.entities[id]),
  );
  return { document, notes: changed.length === 0 ? [] : [`supports: re-derived ${changed.length} support body(ies).`], affected: changed };
}

export const supportsDocument: DocumentExtension = {
  validate: (raw) => supportsErrors(rawSupports(raw)),
  derivedEntityIds: (doc) => supportEntityIds(doc),
  reconcile,
  restore: (raw) => {
    const saved = rawSupports(raw);
    if (saved === undefined || supportsErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order'])) return raw;
    try {
      return withSupportEntities(raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Support bodies change only through re-derivation; a direct edit is refused. */
export const supportsDerivationGuard: DerivationGuard = {
  domain: 'supports',
  check(previous: CadDocument, next: CadDocument) {
    if (next.entities === previous.entities) return null;
    const edited = [...supportEntityIds(previous)].filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    if (edited.length === 0 || withSupportEntities(next) === next) return null;
    return `it would edit the derived geometry of support body(ies) ${edited.slice(0, 5).join(', ')}. Supports change through place_supports and follow their pipe and steel; derived geometry is read-only.`;
  },
};
