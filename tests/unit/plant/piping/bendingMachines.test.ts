/**
 * S3P-PIP-12: bending-machine limits. Hand numbers (CS150 DN100, OD 114.3 mm, spec bendRadiusD 4.5): R = 4.5 x 114.3 = 514.35 mm; a 60 degree turn has tangent R tan 30 = 296.96 mm;
 * the 2000 mm leg between two 60 degree bends keeps 2000 - 2 x 296.96 = 1406.08 mm of straight pipe, the first leg of 3000 mm keeps 2703.04 mm, the last of 2500 mm keeps 2203.04 mm.
 */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import type { BendingMachine, PipingModel } from '@aec/plant/types';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { cs150Line } from './rteFixtures';

const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;

const TWO_BENDS = [
  { direction: '+X', length: 3000 },
  { direction: [0.5, Math.sqrt(3) / 2, 0], length: 2000 },
  { direction: '+X', length: 2500 },
];

function bent(): { doc: CadDocument; lineId: string } {
  const { doc, lineId } = cs150Line(100, '4001');
  const withBend = apply(doc, 'edit_pipe_spec', {
    specId: 'CS150',
    ops: [{ op: 'setHeader', fields: { elbowAngles: { anglesDeg: [90, 45], toleranceDeg: 1, trimmedAllowed: false, bendRadiusD: 4.5 } } }],
  });
  return { doc: apply(withBend, 'route_pipe', { lineId, from: { point: [0, 0, 0], direction: [1, 0, 0] }, legs: TWO_BENDS }), lineId };
}

const machine = (extra: Partial<BendingMachine> & { id: string }): BendingMachine => ({ minRadiusD: 3, ...extra });
const issues = (doc: CadDocument): Array<{ code: string; detail: Record<string, unknown> }> =>
  data<{ issues: Array<{ code: string; detail: Record<string, unknown> }> }>(doc, 'check_piping', {}).issues.filter((issue) =>
    issue.code.startsWith('PIP_BEND_MACHINE'),
  );

describe('set_bending_machines', () => {
  it('stores machines by id, upserts, removes and leaves the input untouched', () => {
    const { doc } = bent();
    const before = JSON.stringify(doc);
    const first = ok(doc, 'set_bending_machines', { machines: [machine({ id: 'A', maxDn: 100 }), machine({ id: 'B', maxAngleDeg: 90 })] });
    expect(JSON.stringify(doc)).toBe(before);
    expect(first.affected).toEqual([]);
    expect(first.summary).toContain('2 machine(s): A, B');
    const upsert = apply(first.document, 'set_bending_machines', { machines: [machine({ id: 'A', maxDn: 150 }), machine({ id: 'C' })] });
    expect(piping(upsert).bendingMachines?.map((m) => `${m.id}:${m.maxDn ?? '-'}`)).toEqual(['A:150', 'B:-', 'C:-']);
    const removed = apply(upsert, 'set_bending_machines', { removeIds: ['B'] });
    expect(piping(removed).bendingMachines?.map((m) => m.id)).toEqual(['A', 'C']);
    const replaced = apply(removed, 'set_bending_machines', { machines: [machine({ id: 'Z' })], replace: true });
    expect(piping(replaced).bendingMachines?.map((m) => m.id)).toEqual(['Z']);
    const cleared = apply(replaced, 'set_bending_machines', { replace: true });
    expect(piping(cleared).bendingMachines).toBeUndefined();
  });

  it('refuses duplicate ids, a minimum above its maximum, an unknown removal, and too many machines', () => {
    const { doc } = bent();
    expectRefusal(doc, 'set_bending_machines', { machines: [machine({ id: 'A' }), machine({ id: 'A' })] }, 'RTE_BEND_MACHINE_INVALID');
    expectRefusal(
      doc,
      'set_bending_machines',
      { machines: [machine({ id: 'A', minRadiusD: 8, maxRadiusD: 4 })] },
      'RTE_BEND_MACHINE_INVALID',
    );
    expectRefusal(
      doc,
      'set_bending_machines',
      { machines: [machine({ id: 'A', minWallMm: 9, maxWallMm: 3 })] },
      'RTE_BEND_MACHINE_INVALID',
    );
    expectRefusal(doc, 'set_bending_machines', { removeIds: ['nope'] }, 'RTE_BEND_MACHINE_INVALID');
    expect(execute(doc, 'set_bending_machines', { machines: [{ id: 'A' }] }).rejected).toBe(true);
    const many = Array.from({ length: 150 }, (_, k) => machine({ id: `M${k}` }));
    const filled = apply(doc, 'set_bending_machines', { machines: many });
    expectRefusal(
      filled,
      'set_bending_machines',
      { machines: Array.from({ length: 60 }, (_, k) => machine({ id: `N${k}` })) },
      'RTE_BEND_MACHINE_INVALID',
    );
  });

  it('is a no-op for an identical list', () => {
    const { doc } = bent();
    const set = apply(doc, 'set_bending_machines', { machines: [machine({ id: 'A' })] });
    const again = execute(set, 'set_bending_machines', { machines: [machine({ id: 'A' })] });
    expect(again.document).toBe(set);
    expect(again.summary).toContain('no-op');
    expect(execute(doc, 'set_bending_machines', {}).document).toBe(doc);
  });

  it('survives a save and load, and the loader refuses malformed machine data', () => {
    const { doc } = bent();
    const set = apply(doc, 'set_bending_machines', { machines: [machine({ id: 'A', gripLengthMm: 100 })] });
    expect(piping(deserializeDocument(serializeDocument(set))).bendingMachines).toEqual([machine({ id: 'A', gripLengthMm: 100 })]);
    const raw = piping(set) as unknown as Record<string, unknown>;
    expect(pipingErrors(raw)).toEqual([]);
    expect(pipingErrors({ ...raw, bendingMachines: 'x' })[0]).toContain('bendingMachines');
    expect(pipingErrors({ ...raw, bendingMachines: [{ id: 'A' }] })[0]).toContain('not a valid bending machine');
    expect(pipingErrors({ ...raw, bendingMachines: [machine({ id: 'A', minRadiusD: 5, maxRadiusD: 2 })] })[0]).toContain('above');
    expect(pipingErrors({ ...raw, bendingMachines: [machine({ id: 'A' }), machine({ id: 'A' })] })[0]).toContain('duplicate');
  });
});

describe('check_piping bending-machine findings', () => {
  it('reports nothing without machine data, and nothing when a machine can make every bend', () => {
    const { doc } = bent();
    expect(issues(doc)).toEqual([]);
    const set = apply(doc, 'set_bending_machines', {
      machines: [
        machine({
          id: 'A',
          maxDn: 100,
          minOdMm: 20,
          maxOdMm: 200,
          minWallMm: 1,
          maxWallMm: 20,
          maxRadiusD: 6,
          maxAngleDeg: 90,
          minStraightBetweenBendsMm: 1400,
          gripLengthMm: 2200,
        }),
      ],
    });
    expect(issues(set)).toEqual([]);
  });

  it('reports PIP_BEND_MACHINE_NONE per bend when no machine fits (size, wall, radius, angle) and names why', () => {
    const { doc } = bent();
    const set = apply(doc, 'set_bending_machines', {
      machines: [
        machine({ id: 'small', maxDn: 50 }),
        machine({ id: 'thin', maxWallMm: 2 }),
        machine({ id: 'tight', minRadiusD: 5 }),
        machine({ id: 'loose', minRadiusD: 1, maxRadiusD: 4 }),
        machine({ id: 'light', maxAngleDeg: 45 }),
        machine({ id: 'narrow', minOdMm: 200 }),
        machine({ id: 'thick', minWallMm: 12 }),
        machine({ id: 'wide', maxOdMm: 50 }),
      ],
    });
    const found = issues(set);
    expect(found.map((issue) => issue.code)).toEqual(['PIP_BEND_MACHINE_NONE', 'PIP_BEND_MACHINE_NONE']);
    const rejected = found[0]?.detail['rejected'] as Record<string, string[]>;
    expect(rejected).toMatchObject({
      small: ['diameter'],
      thin: ['wall'],
      tight: ['radius'],
      loose: ['radius'],
      light: ['angle'],
      narrow: ['diameter'],
      thick: ['wall'],
      wide: ['diameter'],
    });
    expect(found[0]?.detail).toMatchObject({ dn: 100, turnDeg: 60, outsideDiameterMm: 114.3, machineId: null, straightOnly: false });
  });

  it('reports PIP_BEND_MACHINE_STRAIGHT when only the straight length between bends or at the end is too short', () => {
    const { doc } = bent();
    const between = apply(doc, 'set_bending_machines', { machines: [machine({ id: 'A', minStraightBetweenBendsMm: 1500 })] });
    const found = issues(between);
    expect(found.map((issue) => issue.code)).toEqual(['PIP_BEND_MACHINE_STRAIGHT', 'PIP_BEND_MACHINE_STRAIGHT']);
    expect(found[0]?.detail).toMatchObject({ straightBeforeMm: 2703.04, straightAfterMm: 1406.08 });
    const grip = apply(doc, 'set_bending_machines', { machines: [machine({ id: 'A', gripLengthMm: 2750 })] });
    expect(issues(grip).map((issue) => issue.code)).toEqual(['PIP_BEND_MACHINE_STRAIGHT', 'PIP_BEND_MACHINE_STRAIGHT']);
    const picked = apply(grip, 'set_bending_machines', { machines: [machine({ id: 'B' })] });
    expect(issues(picked)).toEqual([]);
  });

  it('spool_list names the machine of every bend, and omits bends without machine data', () => {
    const { doc, lineId } = bent();
    const plain = data<{ spools: Array<Record<string, unknown>> }>(doc, 'spool_list', { lineId });
    expect(plain.spools.every((spool) => !('bends' in spool))).toBe(true);
    const set = apply(doc, 'set_bending_machines', {
      machines: [machine({ id: 'tight', minRadiusD: 8 }), machine({ id: 'CNC-60', maxDn: 100 })],
    });
    const listed = data<{ spools: Array<{ bends: Array<{ partId: string; machine: string | null; radiusD: number; turnDeg: number }> }> }>(
      set,
      'spool_list',
      { lineId },
    );
    const bends = listed.spools.flatMap((spool) => spool.bends);
    expect(bends).toHaveLength(2);
    expect(bends.map((bend) => bend.machine)).toEqual(['CNC-60', 'CNC-60']);
    expect(bends[0]).toMatchObject({ turnDeg: 60, radiusD: 4.5 });
    const none = apply(set, 'set_bending_machines', { machines: [machine({ id: 'tiny', maxDn: 25 })], replace: true });
    const unmade = data<{ spools: Array<{ bends: Array<{ machine: string | null }> }> }>(none, 'spool_list', { lineId });
    expect(unmade.spools.flatMap((spool) => spool.bends).map((bend) => bend.machine)).toEqual([null, null]);
  });

  it('measures the straight on the pipe piece next to the bend: a valve in the leg makes the grip a short piece, any non-bend neighbour is a pipe end', () => {
    const { doc, lineId } = bent();
    const runId = piping(doc).runOrder[0] as string;
    const withValve = apply(doc, 'insert_inline_component', { runId, type: 'valveGate', at: { leg: 0, centreDistance: 2200 } });
    const set = apply(withValve, 'set_bending_machines', { machines: [machine({ id: 'A', gripLengthMm: 1000 })] });
    const found = issues(set);
    expect(found.map((issue) => issue.code)).toEqual(['PIP_BEND_MACHINE_STRAIGHT']);
    expect(found[0]?.detail).toMatchObject({ partId: `${runId}/elbow-1`, straightBeforeMm: 309.54 });
    const listed = data<{ spools: Array<{ bends?: Array<{ machine: string | null }> }> }>(set, 'spool_list', { lineId });
    expect(listed.spools.flatMap((spool) => spool.bends ?? []).map((bend) => bend.machine)).toEqual([null, 'A']);
    const clamp = apply(withValve, 'set_bending_machines', {
      machines: [machine({ id: 'A', gripLengthMm: 300, minStraightBetweenBendsMm: 1500 })],
    });
    expect(issues(clamp).map((issue) => issue.code)).toEqual(['PIP_BEND_MACHINE_STRAIGHT', 'PIP_BEND_MACHINE_STRAIGHT']);
  });
});
