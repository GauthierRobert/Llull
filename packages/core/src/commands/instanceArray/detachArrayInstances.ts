/**
 * detach_array_instances (VIS1-3): promote members of an instance array to ordinary `instance` entities.
 * @affects doc.instanceArrays[arrayId].omitted (tombstones: table, count and the other member indices unchanged; the array is removed when no member is left), doc.entities / doc.order (the new instances); affected = the new instance ids then the array id; selection, review viewpoint / issue refs and clashKey sides of a detached member are rewritten to its new instance id
 * @invariant each new instance has the member's world transform, layer, colour, material and scale and the array's component; ids `instance-<step>.<k>` in ascending member order (replay re-mints them); `<arrayId>#<i>` of the other members still names the same member
 * @failure unknown array / undecodable table / empty or fully out-of-range member list / more than MAX_BATCH_IDS members -> unchanged document, affected []
 */

import { z, defineCommand } from '../schema';
import { MAX_BATCH_IDS } from '../limits';
import { changed, noop } from '../noop';
import { decodedTransforms } from '../../geometry/instanceArrays';
import { detachMembers } from './memberEdit';
import { isLiveMember } from '../../geometry/instanceArrays';
import { liveMemberCount } from '../../model/instanceArray';
import type { CommandResult } from '../types';

export const detachArrayInstances = defineCommand({
  name: 'detach_array_instances',
  annotations: { destructive: true },
  description:
    'Turn members of an instance array (add_instance_array, scatter_on_surface) into ordinary instance entities of the same component with the same ' +
    'position, rotation, scale, layer, colour and material, so they can be edited one by one. The detached members leave the array; the array keeps ' +
    'the others with their indices unchanged (an array left empty is removed). Selection and review references to a detached member now name its ' +
    'new instance. Returns the new instance ids, then the array id, in affected. ' +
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
    if (members === 'all' && liveMemberCount(array) > MAX_BATCH_IDS)
      return reject(`${liveMemberCount(array)} members exceed MAX_BATCH_IDS (${MAX_BATCH_IDS}); detach a subset`);
    const wanted =
      members === 'all'
        ? Array.from({ length: array.count }, (_, index) => index).filter((index) => isLiveMember(array, index))
        : [...new Set(members)].sort((a, b) => a - b);
    const indices = wanted.filter((index) => isLiveMember(array, index));
    const skipped = wanted.filter((index) => !isLiveMember(array, index));
    if (indices.length === 0)
      return reject(
        wanted.length === 0 ? 'members is empty' : `no present member among [${wanted.join(', ')}] (the array has ${array.count} rows)`,
      );
    if (indices.length > MAX_BATCH_IDS) return reject(`${indices.length} members exceed MAX_BATCH_IDS (${MAX_BATCH_IDS}); detach a subset`);
    const { document, ids } = detachMembers(doc, new Map([[arrayId, indices]]));
    const left = liveMemberCount(array) - indices.length;
    const note = skipped.length > 0 ? ` Skipped out of range or already removed: [${skipped.join(', ')}].` : '';
    return changed(
      document,
      `Detached ${ids.length} member(s) of '${arrayId}' [${indices.join(', ')}] into instances [${ids.join(', ')}] of '${array.componentId}'; ` +
        `${left === 0 ? 'the array has no member left and was removed' : `${left} member(s) remain at their old indices`}.${note}`,
      [...ids, arrayId],
    );
  },
});
