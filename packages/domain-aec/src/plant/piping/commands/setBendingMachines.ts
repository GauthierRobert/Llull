import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed, noop } from '@core/commands/noop';
import type { BendingMachine } from '@aec/plant/types';
import { bendingMachineSchema, machineProblem, MAX_BENDING_MACHINES } from '../bendingMachineBounds';
import { getPiping, refuse, withPiping } from '../model';

/**
 * @affects plant.piping.bendingMachines: machines upserted by id (replace: the list becomes exactly `machines`); removeIds dropped; nothing else changes
 * @invariant check_piping and spool_list read the machines; no run is re-derived; a list identical to the stored one is a no-op
 * @failure a duplicate id in machines, a minimum above its maximum, more than 200 machines, an unknown id in removeIds -> RTE_BEND_MACHINE_INVALID; the document is unchanged
 */
export const setBendingMachines = defineCommand({
  name: 'set_bending_machines',
  description:
    'Set the pipe-bending machines of the shop (Smart 3D bend machine data): per machine the largest DN / outside diameter range, wall range, bend centreline radius range in pipe outside diameters (minRadiusD ... maxRadiusD), ' +
    'the shortest straight pipe between two bends (minStraightBetweenBendsMm, the clamp length), the grip length from a pipe end to the first bend (gripLengthMm) and the largest bend angle. Machines are upserted by id; ' +
    'replace: true makes the list exactly `machines`; removeIds drops machines. check_piping then reports PIP_BEND_MACHINE_NONE (no machine can make a pipe bend) / PIP_BEND_MACHINE_STRAIGHT (too little straight pipe), ' +
    'and spool_list names the machine of every bend (data.spools[].bends). No machine data = no machine check. Returns data { machines, count }. Refusal: RTE_BEND_MACHINE_INVALID.',
  params: z.object({
    machines: z.array(bendingMachineSchema).max(MAX_BENDING_MACHINES).optional().describe('Machines to set (upsert by id).'),
    replace: z.boolean().optional().describe('true: the stored list becomes exactly `machines` (default false: upsert).'),
    removeIds: z.array(z.string().min(1)).max(MAX_BENDING_MACHINES).optional().describe('Ids of machines to remove.'),
  }),
  run: (doc, params): CommandResult => {
    const piping = getPiping(doc);
    const given: readonly BendingMachine[] = params.machines ?? [];
    const ids = given.map((machine) => machine.id);
    const duplicate = ids.find((id, index) => ids.indexOf(id) !== index);
    if (duplicate !== undefined)
      return refuse(
        doc,
        'set_bending_machines',
        'RTE_BEND_MACHINE_INVALID',
        `machine id "${duplicate}" is given twice`,
        [duplicate],
        ['machines'],
      );
    const problem = given.map(machineProblem).find((text) => text !== null);
    if (problem !== undefined && problem !== null)
      return refuse(doc, 'set_bending_machines', 'RTE_BEND_MACHINE_INVALID', problem, [], ['machines']);
    const stored = piping.bendingMachines ?? [];
    const removeIds = params.removeIds ?? [];
    const missing = removeIds.filter((id) => !stored.some((machine) => machine.id === id) && !ids.includes(id));
    if (missing.length > 0 && params.replace !== true)
      return refuse(
        doc,
        'set_bending_machines',
        'RTE_BEND_MACHINE_INVALID',
        `no machine ${missing.map((id) => `"${id}"`).join(', ')} to remove`,
        missing,
        ['removeIds'],
      );
    const upserted = params.replace === true ? given : stored.map((machine) => given.find((item) => item.id === machine.id) ?? machine);
    const added = given.filter((machine) => !stored.some((item) => item.id === machine.id));
    const next = (params.replace === true ? upserted : [...upserted, ...added]).filter((machine) => !removeIds.includes(machine.id));
    if (next.length > MAX_BENDING_MACHINES)
      return refuse(doc, 'set_bending_machines', 'RTE_BEND_MACHINE_INVALID', `at most ${MAX_BENDING_MACHINES} machines`, [], ['machines']);
    if (JSON.stringify(next) === JSON.stringify(stored) && (next.length > 0 || piping.bendingMachines === undefined))
      return noop(doc, 'set_bending_machines: the machines already have these values; no-op.');
    const { bendingMachines: _old, ...rest } = piping;
    const document = withPiping(doc, next.length === 0 ? rest : { ...rest, bendingMachines: next });
    return {
      ...changed(
        document,
        `set_bending_machines: ${next.length} machine(s): ${next.map((machine) => machine.id).join(', ') || 'none'}.`,
        [],
      ),
      data: { machines: next, count: next.length },
    };
  },
});
