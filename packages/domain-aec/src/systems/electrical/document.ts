/** Document extension of the electrical slice: validation, derived body ids, restore on load, reconcile after spec edits, and the guard on derived bodies (L8). */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { getElectrical, withElectrical, type ElectricalSlice } from './model';
import { withDerivedMarkers } from './markers/deriveMarkers';
import { withRunEntities } from './route/derive';
import { electricalErrors } from './validate';

const rawElectrical = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['electrical'] : undefined);

/** Runs whose spec object changed while the run did not: their bends / bodies follow the spec. */
function specDependentRuns(previous: ElectricalSlice, next: ElectricalSlice): string[] {
  return next.runOrder.filter((id) => {
    const run = next.runs[id];
    return run !== undefined && previous.runs[id] === run && previous.specs[run.specId] !== next.specs[run.specId];
  });
}

/** The document with its cable markers re-derived from the routes (same object when they already match). */
const markersFollow = (doc: CadDocument): CadDocument => {
  const slice = getElectrical(doc);
  const next = withDerivedMarkers(slice);
  return next === slice ? doc : withElectrical(doc, next);
};

function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const [before, after] = [getElectrical(previous), getElectrical(next)];
  if (before === after) return { document: next, notes: [], affected: [] };
  const stale = specDependentRuns(before, after);
  if (stale.length === 0) return { document: markersFollow(next), notes: [], affected: [] };
  const document = markersFollow(stale.reduce(withRunEntities, next));
  const runs = getElectrical(document).runs;
  const broken = stale.filter((id) => runs[id]?.broken !== undefined && after.runs[id]?.broken === undefined);
  return {
    document,
    notes: [
      `electrical: re-derived ${stale.length} run(s) after a spec edit${broken.length === 0 ? '' : `; now broken: ${broken.join(', ')}`}.`,
    ],
    affected: stale.flatMap((id) => [id, ...(runs[id]?.entityIds ?? []), ...(after.runs[id]?.entityIds ?? [])]),
  };
}

export const electricalDocument: DocumentExtension = {
  validate: (raw) => electricalErrors(rawElectrical(raw), raw['building']),
  derivedEntityIds: (doc) => new Set(Object.values(getElectrical(doc).runs).flatMap((run) => run.entityIds)),
  reconcile,
  restore: (raw) => {
    const saved = rawElectrical(raw);
    if (saved === undefined || electricalErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order'])) return raw;
    try {
      const slice = saved as ElectricalSlice;
      const restored = markersFollow(slice.runOrder.reduce(withRunEntities, raw as unknown as CadDocument));
      return restored as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Run bodies change only through the electrical commands (those replace the slice); a direct edit of a body is refused. */
export const electricalDerivationGuard: DerivationGuard = {
  domain: 'electrical',
  check(previous: CadDocument, next: CadDocument) {
    if (getElectrical(next) !== getElectrical(previous) || next.entities === previous.entities) return null;
    const ids = Object.values(getElectrical(previous).runs).flatMap((run) => run.entityIds);
    const edited = ids.filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    return edited.length === 0
      ? null
      : `it would edit the derived geometry of containment body(ies) ${edited.slice(0, 5).join(', ')}${edited.length > 5 ? ' ...' : ''}. Containment changes through route_containment, convert_cable_tray, delete_containment_run; derived geometry is read-only.`;
  },
};
