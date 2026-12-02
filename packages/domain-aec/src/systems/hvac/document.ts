/** Document extension of the HVAC slice: validation, derived body ids, restore on load, reconcile after spec edits, and the guard on derived bodies (L8). */

import { own } from '../shared/own';
import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { reconcileRequirements } from './airflow/assign';
import { getHvac, type HvacSlice } from './model';
import { withDuctEntities, withDuctsEntities } from './route/derive';
import { hvacErrors } from './validate';

const rawHvac = (raw: Record<string, unknown>): unknown => (isRecord(raw['systems']) ? raw['systems']['hvac'] : undefined);

/** Runs whose spec object changed while the run did not: their elbows / bodies follow the spec. */
function specDependentRuns(previous: HvacSlice, next: HvacSlice): string[] {
  return next.runOrder.filter((id) => {
    const run = own(next.runs, id);
    return run !== undefined && own(previous.runs, id) === run && own(previous.specs, run.specId) !== own(next.specs, run.specId);
  });
}

function reconcileSpecs(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const [before, after] = [getHvac(previous), getHvac(next)];
  if (before === after) return { document: next, notes: [], affected: [] };
  const stale = specDependentRuns(before, after);
  if (stale.length === 0) return { document: next, notes: [], affected: [] };
  const document = withDuctsEntities(next, stale);
  const runs = getHvac(document).runs;
  return {
    document,
    notes: [`hvac: re-derived ${stale.length} run(s) after a spec edit.`],
    affected: stale.flatMap((id) => [id, ...(runs[id]?.entityIds ?? []), ...(own(after.runs, id)?.entityIds ?? [])]),
  };
}

/** Duct bodies follow a spec edit; airflow requirements follow their space geometry. */
function reconcile(previous: CadDocument, next: CadDocument): { document: CadDocument; notes: string[]; affected: string[] } {
  const specs = reconcileSpecs(previous, next);
  const airflow = reconcileRequirements(specs.document);
  return { document: airflow.document, notes: [...specs.notes, ...airflow.notes], affected: [...specs.affected, ...airflow.affected] };
}

export const hvacDocument: DocumentExtension = {
  validate: (raw) => hvacErrors(rawHvac(raw)),
  derivedEntityIds: (doc) => new Set(Object.values(getHvac(doc).runs).flatMap((run) => run.entityIds)),
  reconcile,
  restore: (raw) => {
    const saved = rawHvac(raw);
    if (saved === undefined || hvacErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order'])) return raw;
    try {
      const slice = saved as HvacSlice;
      return slice.runOrder.reduce(withDuctEntities, raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Duct bodies change only through the HVAC commands (those replace the slice); a direct edit of a body is refused. */
export const hvacDerivationGuard: DerivationGuard = {
  domain: 'hvac',
  check(previous: CadDocument, next: CadDocument) {
    if (getHvac(next) !== getHvac(previous) || next.entities === previous.entities) return null;
    const ids = Object.values(getHvac(previous).runs).flatMap((run) => run.entityIds);
    const edited = ids.filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    return edited.length === 0
      ? null
      : `it would edit the derived geometry of duct body(ies) ${edited.slice(0, 5).join(', ')}${edited.length > 5 ? ' ...' : ''}. Ductwork changes through route_duct, size_ducts, insert_duct_component, add_air_terminal; derived geometry is read-only.`;
  },
};
