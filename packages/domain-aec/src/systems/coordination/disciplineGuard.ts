/**
 * Discipline ownership (FR-S3P-31, TR-S3P-13 ownership half): a derivation guard that refuses a command whose result changes or removes an object owned by another
 * discipline than the active one. Same mechanism as the object lock (`lockGuard.ts`); an override with a recorded reason (set_active_discipline forceReason) lifts it.
 */

import { type DerivationGuard, type GuardRefusal, WHOLE_DOCUMENT_REPLACEMENTS } from '@core/commands/derivation';
import { commandError } from '@core/commands/noop';
import { COORDINATION_REMEDIATION } from './codes';
import { changed, sameRecords } from './lockGuard';
import { getCoordination, ownerOf, ownershipOf } from './model';
import { labelOf, objectExists } from './resolve';

/** Commands the ownership guard never judges: the two that write ownership (set_discipline_owner judges itself against the active discipline). */
const EXEMPT = new Set(['set_discipline_owner', 'set_active_discipline']);

/**
 * @invariant a command changes or removes an object owned by another discipline only while no active discipline is set or an override reason is recorded; objects nobody owns are free; derived consequences on owned objects are judged like direct edits
 * @invariant cheap: no active discipline, an override, no foreign owner or one reference comparison of the records the lock guard reads ends the check
 * @invariant a command that changed the ownership record (a build_project with set_active_discipline steps) is not judged by the outer check: each inner step was judged by its own check
 * @invariant exempt: set_discipline_owner, set_active_discipline, whole-document replacements and history replay (an owner set after the steps were recorded never refuses a replay)
 */
export const disciplineGuard: DerivationGuard = {
  domain: 'discipline',
  check(previous, next, commandName, context): string | GuardRefusal | null {
    if (context?.replaying === true || EXEMPT.has(commandName) || WHOLE_DOCUMENT_REPLACEMENTS.has(commandName)) return null;
    const slice = getCoordination(previous);
    // A composite (build_project) that itself changed the ownership record ran its inner steps through this guard one by one: the outer check would judge them against the wrong discipline.
    if (getCoordination(next).ownership !== slice.ownership) return null;
    const record = ownershipOf(slice);
    const active = record.active;
    if (active === undefined || record.forceReason !== undefined) return null;
    const foreign = Object.keys(record.owners).filter((id) => ownerOf(record, id) !== active);
    if (foreign.length === 0 || sameRecords(previous, next)) return null;
    const touched = foreign.filter((id) => objectExists(previous, id) && changed(previous, next, id));
    if (touched.length === 0) return null;
    return {
      reason: `S3P_DISCIPLINE_OWNED — ${touched.map((id) => `${labelOf(previous, id)} (${ownerOf(record, id)})`).join(', ')} ${touched.length === 1 ? 'belongs' : 'belong'} to another discipline than the active ${active}; set_active_discipline as the owner, or with a forceReason`,
      error: commandError('S3P_DISCIPLINE_OWNED', COORDINATION_REMEDIATION['S3P_DISCIPLINE_OWNED'] ?? '', touched, [], {
        active,
        owners: Object.fromEntries(touched.map((id) => [id, ownerOf(record, id) ?? ''])),
      }),
    };
  },
};
