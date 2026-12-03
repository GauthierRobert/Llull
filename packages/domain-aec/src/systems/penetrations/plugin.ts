/**
 * Penetrations plugin (systems 03 SVC-M4, gap 12 S3P-M9, FR-SVC-14..16 / FR-S3P-18), toolset `coordination`, slice `doc.systems.penetrations`: crossings of pipe runs, ducts and trays /
 * conduits with slabs, walls, gratings and members (re-derived on every read), provisions (opening / sleeve) linked to their crossing, firestops, the To Do List provider, the clash
 * exemption of covered crossings and the IFC openings / sleeves.
 */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { getBuilding } from '../../building/model';
import { regenerateBuilding } from '../../building/evaluate/evaluateElements';
import { allHostOpeningsKey } from '../../steel/hostOpenings';
import { registerClashExemptions } from '../../industrial/clash/clashSources';
import { registerTakeoffSource } from '../../building/quantities/takeoffSources';
import { penetrationEntityProperties } from './properties';
import { addProvisionTakeoff } from './takeoffSource';
import { registerTodoProvider } from '../coordination/todoProviders';
import { penetrationsCatalog } from './catalog';
import { coveredCrossingPairs } from './clashExemptions';
import { reconcileProvisions } from './reconcile';
import { sleeveEntityIds, withSleeveEntities, withoutSleeveEntities } from './sleeves';
import { penetrationsTodoProvider } from './todoProvider';
import { penetrationsErrors } from './validate';

const rawSlice = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['penetrations'] : undefined);

/** Provisions follow / drop with their crossing, then the sleeve bodies are rebuilt when anything they depend on changed. */
function reconcilePenetrations(
  previous: CadDocument,
  next: CadDocument,
): { document: CadDocument; notes: readonly string[]; affected: readonly string[] } {
  if (previous.systems?.penetrations !== undefined && next.systems?.penetrations === undefined)
    return { document: withoutSleeveEntities(next), notes: [], affected: [] };
  const reconciled = reconcileProvisions(previous, next);
  const first =
    reconciled.document.building === undefined ||
    (previous.building?.elements === reconciled.document.building?.elements &&
      previous.systems?.penetrations === reconciled.document.systems?.penetrations) ||
    allHostOpeningsKey(previous) === allHostOpeningsKey(reconciled.document)
      ? reconciled
      : { ...reconciled, document: regenerateBuilding(reconciled.document, getBuilding(reconciled.document)) };
  const quiet =
    first.document === next &&
    next.systems?.penetrations === undefined &&
    (previous.systems?.penetrations === undefined || sleeveEntityIds(next).size === 0);
  if (quiet) return { document: next, notes: [], affected: [] };
  if (previous.systems?.penetrations === first.document.systems?.penetrations && first.document === next) return first;
  const rebuilt = withSleeveEntities(first.document);
  if (rebuilt === first.document) return first;
  const changed = [...new Set([...sleeveEntityIds(first.document), ...sleeveEntityIds(rebuilt)])].filter(
    (id) => JSON.stringify(first.document.entities[id]) !== JSON.stringify(rebuilt.entities[id]),
  );
  return {
    document: rebuilt,
    notes: [...first.notes, `sleeves: re-derived ${changed.length} sleeve body(ies).`],
    affected: [...first.affected, ...changed],
  };
}

const penetrationsDocument: DocumentExtension = {
  validate: (raw) => penetrationsErrors(rawSlice(raw)),
  derivedEntityIds: (doc) => sleeveEntityIds(doc),
  restore: (raw) => {
    const saved = rawSlice(raw);
    if (saved === undefined || penetrationsErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order']))
      return raw;
    try {
      return withSleeveEntities(raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
  reconcile: reconcilePenetrations,
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Sleeve bodies change only through re-derivation; a direct edit is refused. */
const penetrationsGuard: DerivationGuard = {
  domain: 'penetrations',
  check(previous: CadDocument, next: CadDocument) {
    if (next.entities === previous.entities) return null;
    const edited = [...sleeveEntityIds(previous)].filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    if (edited.length === 0 || withSleeveEntities(next) === next) return null;
    return `it would edit the derived geometry of sleeve body(ies) ${edited.slice(0, 5).join(', ')}. Sleeves change through request_provision and follow their provision; derived geometry is read-only.`;
  },
};

export const penetrationsPlugin: CadPlugin = {
  name: 'penetrations',
  toolset: 'coordination',
  commands: penetrationsCatalog,
  document: penetrationsDocument,
  guards: [penetrationsGuard],
  entityProperties: penetrationEntityProperties,
  onInstall: () => {
    registerTakeoffSource(addProvisionTakeoff);
    registerTodoProvider(penetrationsTodoProvider);
    registerClashExemptions((doc) => (doc.systems?.penetrations === undefined ? new Set() : coveredCrossingPairs(doc)));
  },
};
