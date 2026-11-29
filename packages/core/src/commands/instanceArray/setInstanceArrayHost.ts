/**
 * set_instance_array_host: declare what an instance array is fastened to, so `check_clashes` skips member x host hard clashes.
 * @affects doc.instanceArrays[arrayId].connectedTo (replaced, or removed for an empty list); affected: [arrayId]
 * @invariant the host ids are stored as given, not resolved (a plant part or building element is re-derived and may not exist yet); the table, count and omitted are unchanged
 * @failure unknown array / more than MAX_ARRAY_HOSTS ids / empty or over-long id -> unchanged document, affected []
 */

import { defineCommand, z } from '../schema';
import { changed, noop } from '../noop';
import { MAX_ARRAY_HOSTS, parseInstanceMemberId } from '../../model/instanceArray';
import { memberAsInstance } from '../../geometry/instanceArrays';
import { isRecord } from '../../lib/isRecord';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';

/** True when `id` names an entity, an instance array, a member of one or a building element of `doc` right now. */
function resolves(doc: CadDocument, id: string): boolean {
  if (Object.hasOwn(doc.entities, id) || Object.hasOwn(doc.instanceArrays ?? {}, id)) return true;
  const member = parseInstanceMemberId(id);
  const array =
    member === null || !Object.hasOwn(doc.instanceArrays ?? {}, member.arrayId) ? undefined : doc.instanceArrays?.[member.arrayId];
  if (member !== null && array !== undefined && memberAsInstance(array, member.index) !== null) return true;
  const building: unknown = (doc as { building?: unknown }).building;
  const elements = isRecord(building) ? building['elements'] : undefined;
  return isRecord(elements) && Object.hasOwn(elements, id);
}

export const setInstanceArrayHost = defineCommand({
  name: 'set_instance_array_host',
  annotations: { idempotent: true },
  description:
    'Declare the parts an instance array (add_instance_array) is fastened to, e.g. a bolt array through the plates it holds. check_clashes then ' +
    'reports no hard clash between a member of the array and a host (it counts them in data.connectedSkipped and the summary instead). A host is a ' +
    'building element id, a plant part id ("run-4/pipe-2", or the run id "run-4"), another array id or a member "<arrayId>#<i>". Replaces the previous ' +
    'list; an empty list removes the declaration. Ids are stored as given and not resolved (derived parts may not exist yet); ids that match nothing now ' +
    `are listed in the summary. Refused: unknown array, more than ${MAX_ARRAY_HOSTS} hosts, an empty or over-long id.`,
  params: z.object({
    arrayId: z.string().describe('Id of the instance array (add_instance_array returns it as data.arrayId).'),
    hostIds: z
      .array(z.string())
      .describe(
        'Ids of the parts the array is fastened to (building element, plant part or run, array, "<arrayId>#<i>"). [] clears the list.',
      ),
  }),
  run: (doc, { arrayId, hostIds }): CommandResult => {
    const reject = (reason: string): CommandResult => noop(doc, `set_instance_array_host: ${reason}; no-op.`);
    const array = doc.instanceArrays !== undefined && Object.hasOwn(doc.instanceArrays, arrayId) ? doc.instanceArrays[arrayId] : undefined;
    if (array === undefined) return reject(`no instance array '${arrayId}'`);
    const hosts = [...new Set(hostIds)];
    if (hosts.length > MAX_ARRAY_HOSTS) return reject(`${hosts.length} hosts exceed the limit of ${MAX_ARRAY_HOSTS}`);
    if (hosts.some((host) => host.length === 0 || host.length > 256)) return reject('a host id is empty or longer than 256 characters');
    const { connectedTo: _before, ...rest } = array;
    void _before;
    const next = hosts.length === 0 ? rest : { ...rest, connectedTo: hosts };
    const unresolved = hosts.filter((host) => !resolves(doc, host));
    const note = unresolved.length === 0 ? '' : ` Not found in the document now (kept): ${unresolved.join(', ')}.`;
    return changed(
      { ...doc, instanceArrays: { ...doc.instanceArrays, [arrayId]: next } },
      hosts.length === 0
        ? `Cleared the hosts of instance array '${arrayId}'.`
        : `Instance array '${arrayId}' is fastened to ${hosts.length} host(s): ${hosts.join(', ')}.${note}`,
      [arrayId],
    );
  },
});
