/**
 * The object lock (FR-S3P-30, TR-S3P-13): a derivation guard that refuses any command whose result changes or removes an object whose status is not `working`.
 * Pattern of the PLM release lock (`packages/plm/src/guard.ts`).
 */

import type { CadDocument } from '@core/model/types';
import { type DerivationGuard, type GuardRefusal, WHOLE_DOCUMENT_REPLACEMENTS } from '@core/commands/derivation';
import { commandError } from '@core/commands/noop';
import { COORDINATION_REMEDIATION } from './codes';
import { getCoordination, lockedIds, statusOf } from './model';
import { getBuilding } from '@aec/building/model';
import { getPlantData } from '@aec/plant/data/model';
import { getPid } from '@aec/plant/pid/state';
import { getPiping } from '@aec/plant/piping/model';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { labelOf, objectExists, watchedValues } from './resolve';

/** Commands the lock never judges: the status command itself. */
const EXEMPT = new Set(['set_object_status']);

export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const [left, right] = [a as Record<string, unknown>, b as Record<string, unknown>];
  const keys = Object.keys(left);
  if (keys.length !== Object.keys(right).length) return false;
  return keys.every((key) => Object.hasOwn(right, key) && sameValue(left[key], right[key]));
}

/**
 * Whether a record of object `id` differs between the two documents: a changed reference is compared by value, so a command that regenerates the identical
 * record (a replay) is not an edit.
 */
export function changed(previous: CadDocument, next: CadDocument, id: string): boolean {
  const [before, after] = [watchedValues(previous, id), watchedValues(next, id)];
  for (const slot of new Set([...before.keys(), ...after.keys()])) if (!sameValue(before.get(slot), after.get(slot))) return true;
  return false;
}

/** Whether the two documents hold the very same top-level records every watched slot reads (then no object can differ). */
export function sameRecords(previous: CadDocument, next: CadDocument): boolean {
  const [a, b] = [getBuilding(previous), getBuilding(next)];
  const [dataA, dataB] = [getPlantData(previous), getPlantData(next)];
  const [pipingA, pipingB] = [getPiping(previous), getPiping(next)];
  const [hvacA, hvacB] = [getHvac(previous), getHvac(next)];
  return (
    previous.entities === next.entities &&
    a.elements === b.elements &&
    dataA.objects === dataB.objects &&
    dataA.objectOrder === dataB.objectOrder &&
    pipingA.lines === pipingB.lines &&
    pipingA.tieIns === pipingB.tieIns &&
    pipingA.runs === pipingB.runs &&
    getPid(previous).items === getPid(next).items &&
    getElectrical(previous).runs === getElectrical(next).runs &&
    hvacA.runs === hvacB.runs &&
    hvacA.components === hvacB.components &&
    hvacA.terminals === hvacB.terminals &&
    getCoordination(previous).status === getCoordination(next).status
  );
}

/**
 * @invariant a command changes or removes an object only while its status is working; derived consequences on other objects are not judged
 * @invariant a locked object keeps its status record: a command (a history edit, delete, suppress or reorder of the approval step) that alters or drops it is refused, so leaving approved always goes through set_object_status as reviewer
 * @invariant an object whose status record this command wrote (record changed, record step >= the document's next step number (a build_project records each inner action as its own step), and the record is working or was written over a working one, i.e. written while this command ran) is not judged by the outer check: the steps of a build_project were each judged by their own check
 * @invariant cheap: one reference comparison of the records the slots read when nothing changed; otherwise the locked objects' own records, with run indexes built once per runs record
 * @invariant exempt: set_object_status, whole-document replacements and history replay (a lock added after the steps were recorded never refuses a replay)
 */
export const objectLockGuard: DerivationGuard = {
  domain: 'coordination',
  check(previous, next, commandName, context): string | GuardRefusal | null {
    if (context?.replaying === true || EXEMPT.has(commandName) || WHOLE_DOCUMENT_REPLACEMENTS.has(commandName)) return null;
    const slice = getCoordination(previous);
    const locked = lockedIds(slice);
    if (locked.length === 0 || sameRecords(previous, next)) return null;
    const after = getCoordination(next);
    const step = typeof previous.nextStepNumber === 'number' ? previous.nextStepNumber : 1;
    const touched = locked.filter((id) => {
      const [was, now] = [statusOf(slice, id), statusOf(after, id)];
      if (now !== undefined && now !== was && now.step >= step && (now.state === 'working' || now.reopened === true)) return false;
      if (objectExists(previous, id) && !sameValue(was, now)) return true;
      return changed(previous, next, id);
    });
    if (touched.length === 0) return null;
    const first = touched[0] as string;
    const status = statusOf(slice, first);
    return {
      reason: `S3P_OBJECT_LOCKED — ${touched.map((id) => labelOf(previous, id)).join(', ')} ${touched.length === 1 ? 'is' : 'are'} ${status?.state ?? 'locked'} (${status?.reason ?? ''}); set_object_status to working first`,
      error: commandError('S3P_OBJECT_LOCKED', COORDINATION_REMEDIATION['S3P_OBJECT_LOCKED'] ?? '', touched, [], {
        states: Object.fromEntries(touched.map((id) => [id, statusOf(slice, id)?.state ?? 'locked'])),
      }),
    };
  },
};
