/** Batch commands: delete_entities / move_entities / duplicate_entities act on many entities as one undo step. */

import type { CadDocument, Entity } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, looseVec3, vec3, z } from '../schema';
import { MAX_BATCH_IDS } from '../limits';
import { referenceSuffix, withEntities, withoutEntities } from '../entity/entityOps';
import { idPrefixOf, nextId } from '../../lib/id';
import { ORIGIN } from '../../lib/vec3';
import { translated } from '../solids/shared';
import { changed, noop } from '../noop';
import { copyMembers, deleteMembers, detachMembers, splitMemberRefs, type MemberRemoval } from '../instanceArray/memberEdit';

type BatchIds =
  | { readonly ok: true; readonly existing: string[]; readonly members: MemberRemoval; readonly label: string; readonly skipped: string }
  | { readonly ok: false; readonly result: CommandResult };

/**
 * Validate and split the `ids` of a batch command (`delete_entities`, `move_entities`).
 * @param emptyDetail summary text (after `<command>: `) used when `ids` is empty
 * @failure empty, > MAX_BATCH_IDS, or no listed entity exists -> `{ ok: false, result }` no-op
 * @param acceptMembers true: `<arrayId>#<i>` references of instance arrays are resolved into `members` (delete / move); false: they count as missing
 * @invariant `existing` is de-duplicated, in first-seen order; `label` = "<n> entit(y|ies) [ids]" (+ " and <m> array member(s) [refs]"), `skipped` = missing-ids suffix
 */
function resolveBatchIds(doc: CadDocument, command: string, ids: readonly string[], emptyDetail: string, acceptMembers = false): BatchIds {
  const fail = (summary: string): BatchIds => ({ ok: false, result: noop(doc, `${command}: ${summary}`) });
  if (ids.length === 0) return fail(emptyDetail);
  if (ids.length > MAX_BATCH_IDS) return fail(`${ids.length} ids exceeds MAX_BATCH_IDS (${MAX_BATCH_IDS}).`);
  const split = splitMemberRefs(doc, ids);
  const members: MemberRemoval = acceptMembers ? split.members : new Map();
  const refs = [...members].flatMap(([arrayId, indices]) => indices.map((index) => `${arrayId}#${index}`));
  const existing = split.entityIds;
  const missing = acceptMembers
    ? split.unknown
    : [...split.unknown, ...[...split.members].flatMap(([arrayId, indices]) => indices.map((index) => `${arrayId}#${index}`))];
  if (existing.length === 0 && refs.length === 0) return fail(`no listed entity exists (missing: [${missing.join(', ')}]).`);
  const parts = [
    ...(existing.length > 0 ? [`${existing.length} entit${existing.length === 1 ? 'y' : 'ies'} [${existing.join(', ')}]`] : []),
    ...(refs.length > 0 ? [`${refs.length} array member${refs.length === 1 ? '' : 's'} [${refs.join(', ')}]`] : []),
  ];
  return {
    ok: true,
    existing,
    members,
    label: parts.join(' and '),
    skipped: missing.length > 0 ? ` Skipped missing: [${missing.join(', ')}].` : '',
  };
}

/**
 * @affects removes every existing listed entity from entities/order/selection; prunes them from
 *          all group memberIds; dissolves any group left with fewer than 2 members; a listed `<arrayId>#<i>` member is tombstoned in its array (`omitted`), affected also lists the array ids
 * @invariant all remaining group memberIds exist in entities; missing/duplicate ids are skipped; other members keep their indices (memberEdit.ts)
 * @failure empty ids, > MAX_BATCH_IDS ids, or none exist -> no-op, affected:[]
 */
export const deleteEntities = defineCommand({
  name: 'delete_entities',
  annotations: { destructive: true },
  description:
    'Permanently remove several entities in one step (one undo). An id "<arrayId>#<index>" removes that member from its instance array (the ' +
    'array keeps the others at the same indices; an emptied array is removed; affected then also lists the array id). Entities are also removed from groups, and groups left with fewer than ' +
    '2 members are dissolved. Ids that do not exist are skipped and listed in the summary; if none exist nothing changes.',
  params: z.object({
    ids: z
      .array(z.string())
      .describe(`Entity ids or instance-array member refs to delete (non-empty, at most ${MAX_BATCH_IDS}). Missing ids are skipped.`),
  }),
  run: (doc, { ids }): CommandResult => {
    const batch = resolveBatchIds(doc, 'delete_entities', ids, 'ids must be a non-empty array of strings.', true);
    if (!batch.ok) return batch.result;
    const { existing, members, label, skipped } = batch;
    const trimmed = deleteMembers(doc, members);
    const { document, dissolvedGroups, prunedReferences } = withoutEntities(trimmed.document, new Set(existing));
    const dissolveSuffix = dissolvedGroups.length > 0 ? ` Dissolved group(s): [${dissolvedGroups.join(', ')}] (fell below 2 members).` : '';
    return changed(document, `Deleted ${label}.${dissolveSuffix}${referenceSuffix(prunedReferences)}${skipped}`, [
      ...existing,
      ...trimmed.arrayIds,
    ]);
  },
});

/**
 * @affects translates every existing listed entity by delta; a listed `<arrayId>#<i>` member is first detached into an instance; affected = the moved ids (new instance ids for members)
 * @invariant only position changes; missing/duplicate ids are skipped
 * @failure empty ids, > MAX_BATCH_IDS ids, or none exist -> no-op, affected:[]
 */
export const moveEntities = defineCommand({
  name: 'move_entities',
  description:
    'Translate several entities by the same delta in one step (one undo). An id "<arrayId>#<index>" first detaches that member into an ordinary ' +
    'instance (detach_array_instances) and moves it; affected then lists the new instance ids. Ids that do not exist are skipped and listed in the summary; ' +
    'if none exist nothing changes.',
  params: z.object({
    ids: z
      .array(z.string())
      .describe(`Entity ids or instance-array member refs to move (non-empty, at most ${MAX_BATCH_IDS}). Missing ids are skipped.`),
    delta: vec3('Translation [dx, dy, dz] in document units applied to every entity.'),
  }),
  run: (doc, { ids, delta }): CommandResult => {
    const batch = resolveBatchIds(doc, 'move_entities', ids, 'ids must be a non-empty array.', true);
    if (!batch.ok) return batch.result;
    const { existing, members, label, skipped } = batch;
    const { document: detached, ids: detachedIds } = detachMembers(doc, members);
    const entities = { ...detached.entities };
    for (const id of [...existing, ...detachedIds]) {
      const target = entities[id];
      if (target) entities[id] = translated(target, delta);
    }
    const detachNote =
      detachedIds.length > 0 ? ` Array members became instances [${detachedIds.join(', ')}] (detach_array_instances).` : '';
    return changed({ ...detached, entities }, `Moved ${label} by [${delta.join(', ')}].${detachNote}${skipped}`, [
      ...existing,
      ...detachedIds,
    ]);
  },
});

/**
 * @affects creates one copy per existing listed entity at original.position + offset; a listed `<arrayId>#<i>` member becomes a new `instance` of the array's component at its world transform + offset (array unchanged); affected = the new ids (entities in input order, then members by array and index)
 * @invariant originals and instance arrays are unchanged; missing/duplicate ids are skipped
 * @failure empty ids, > MAX_BATCH_IDS ids, or none exist -> no-op, affected:[]
 */
export const duplicateEntities = defineCommand({
  name: 'duplicate_entities',
  description:
    'Clone several entities in one step (one undo), placing each copy at original.position + offset. ' +
    'Group membership is not copied. An id "<arrayId>#<index>" copies that instance-array member into an ordinary instance of the array\'s ' +
    "component at the member's transform + offset (the array is unchanged). Ids that do not exist (or omitted / out-of-range members) are skipped and " +
    'listed in the summary; if none exist nothing changes. Returns the new ids in affected: entity copies in input order, then member copies.',
  params: z.object({
    ids: z
      .array(z.string())
      .describe(`Entity ids or instance-array member refs to duplicate (non-empty, at most ${MAX_BATCH_IDS}). Missing ids are skipped.`),
    offset: looseVec3('Optional [dx, dy, dz] offset applied to every copy. Defaults to [0, 0, 0] (exact overlap).').optional(),
  }),
  run: (doc, { ids, offset = ORIGIN }): CommandResult => {
    const batch = resolveBatchIds(doc, 'duplicate_entities', ids, 'ids must be a non-empty array.', true);
    if (!batch.ok) return batch.result;
    const { existing, members, label, skipped } = batch;
    const copies = existing.map((id): Entity => {
      const source = doc.entities[id] as Entity;
      const copy: Entity = { ...translated(source, offset), id: nextId(idPrefixOf(source.id, source.kind)) };
      delete copy.patternSourceId;
      return copy;
    });
    const memberCopies = copyMembers(doc, members).map((copy): Entity => translated(copy, offset));
    const all = [...copies, ...memberCopies];
    const newIds = all.map((copy) => copy.id);
    return changed(
      withEntities(doc, all),
      `Duplicated ${label} → [${newIds.join(', ')}] at offset [${offset.join(', ')}].${skipped}`,
      newIds,
    );
  },
});
