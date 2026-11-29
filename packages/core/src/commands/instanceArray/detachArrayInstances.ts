/**
 * detach_array_instances (VIS1-3): promote members of an instance array to ordinary `instance` entities.
 * @affects doc.instanceArrays[arrayId] (re-packed without the members; removed when empty), doc.entities / doc.order (the new instances), selection and review member references of the array (remapped)
 * @invariant each new instance has the member's world transform, layer, colour, material and scale and the array's component; ids `instance-<step>.<k>` in ascending member order (replay re-mints them); the remaining members keep their relative order and move up to close the gap
 * @failure unknown array / undecodable table / empty or fully out-of-range member list / more than MAX_BATCH_IDS members -> unchanged document, affected []
 */

import { z, defineCommand } from '../schema';
import { MAX_BATCH_IDS } from '../limits';
import { changed, noop } from '../noop';
import { decodedTransforms } from '../../geometry/instanceArrays';
import { withDetachedInstances, withoutMembers } from './memberEdit';
import type { CommandResult } from '../types';

export const detachArrayInstances = defineCommand({
  name: 'detach_array_instances',
  annotations: { destructive: true },
  description:
    'Turn members of an instance array (add_instance_array, scatter_on_surface) into ordinary instance entities of the same component with the same ' +
    'position, rotation, scale, layer, colour and material, so they can be edited one by one. The detached members leave the array; the array keeps ' +
    'the others (an array left empty is removed). Members after a removed one MOVE UP: member k becomes k minus the number of removed members below ' +
    'it; selection and review references to members are remapped. Returns the new instance ids in affected, in ascending member order. ' +
    `At most ${MAX_BATCH_IDS} members per call. Out-of-range indices are skipped and listed.`,
  params: z.object({
    arrayId: z
      .string()
      .describe('Id of the instance array (add_instance_array returns it as data.arrayId; members are "<arrayId>#<index>").'),
    members: z
      .union([z.array(z.number().int().min(0)), z.literal('all')])
      .optional()
      .describe('Member indices to detach, or "all" (default).'),
  }),
  run: (doc, { arrayId, members = 'all' }): CommandResult => {
    const reject = (reason: string): CommandResult => noop(doc, `detach_array_instances: ${reason}; no-op.`);
    const array = doc.instanceArrays !== undefined && Object.hasOwn(doc.instanceArrays, arrayId) ? doc.instanceArrays[arrayId] : undefined;
    if (array === undefined) return reject(`no instance array '${arrayId}'`);
    if (decodedTransforms(array) === null) return reject(`instance array '${arrayId}' is not decodable`);
    const wanted =
      members === 'all' ? Array.from({ length: array.count }, (_, index) => index) : [...new Set(members)].sort((a, b) => a - b);
    const indices = wanted.filter((index) => index < array.count);
    const skipped = wanted.filter((index) => index >= array.count);
    if (indices.length === 0) return reject(wanted.length === 0 ? 'members is empty' : `no member in range (the array has ${array.count})`);
    if (indices.length > MAX_BATCH_IDS) return reject(`${indices.length} members exceed MAX_BATCH_IDS (${MAX_BATCH_IDS}); detach a subset`);
    const { document: without, removed } = withoutMembers(doc, new Map([[arrayId, indices]]));
    const { document, ids } = withDetachedInstances(without, removed);
    const left = array.count - indices.length;
    const note = skipped.length > 0 ? ` Skipped out of range: [${skipped.join(', ')}].` : '';
    return changed(
      document,
      `Detached ${ids.length} member(s) of '${arrayId}' [${indices.join(', ')}] into instances [${ids.join(', ')}] of '${array.componentId}'; ` +
        `${left === 0 ? 'the array is empty and was removed' : `${left} member(s) remain (renumbered 0..${left - 1})`}.${note}`,
      ids,
    );
  },
});
