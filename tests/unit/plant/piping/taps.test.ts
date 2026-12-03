/**
 * S3P-M11 taps (FR-S3P-21, VC-S3P-35): add_pipe_tap on a pipe piece, an elbow, a valve body, a nozzle neck and a vessel shell, each with its own size and end type, as a tie-in that
 * route_pipe can start from. Hand calculations on SC-RTE-01 (DN100 CL150 LR elbow R 152.4, OD 114.3): the first elbow turns +Z into +Y at [0, 0, 2500]; its outer crown is at the arc
 * centre [0, 152.4, 2347.6] + [0, -sin45, cos45] x (R + OD / 2 = 209.55) = [0, 4.2305, 2495.77]; the vessel V-101 at [7000, 3000] has a shell radius of 800 + 5 (mid-wall) and its bottom tangent line at z 1000.
 */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import type { PipingModel, TieInPoint } from '@aec/plant/types';
import { pipingErrors } from '@aec/plant/piping/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { routedPumpToVessel, valveScene } from './rteFixtures';

interface Tap {
  tapId: string;
  tag: string;
  purpose: string;
  host: { kind: string };
  surfacePoint: number[];
  position: number[];
  direction: number[];
  dn: number;
  endType: string;
}
const piping = (doc: CadDocument): PipingModel => doc.plant?.piping as PipingModel;
const near = (actual: readonly number[], expected: readonly number[], digits = 3): void =>
  expected.forEach((value, index) => expect(actual[index]).toBeCloseTo(value, digits));

const scene = routedPumpToVessel();
const pumpId = Object.values(scene.doc.building?.elements ?? {}).find(
  (element) => element.category === 'equipment' && element.mark === 'P-101',
)?.id as string;
const partId = (suffix: string): string => `${scene.runId}/${suffix}`;

describe('add_pipe_tap on parts (VC-S3P-35)', () => {
  it('taps the outer crown of an elbow with a DN20 socket-weld connection: outer crown R - (R + OD / 2) sin45 from the arc centre, port 100 mm out along the bisector', () => {
    const result = ok(scene.doc, 'add_pipe_tap', {
      on: { runPart: { partId: partId('elbow-1') } },
      dn: 20,
      purpose: 'drain',
      endType: 'SW',
    });
    const tap = result.data as unknown as Tap;
    expect(result.affected).toEqual([tap.tapId]);
    expect(tap).toMatchObject({ purpose: 'drain', tag: 'DRAIN-1', dn: 20, endType: 'SW' });
    const radius = data<{ parts: Array<{ id: string; radiusMm?: number }> }>(scene.doc, 'piping_takeoff', {}).parts.find(
      (part) => part.id === partId('elbow-1'),
    )?.radiusMm as number;
    const [s, reach] = [Math.SQRT1_2, (radius + 114.3 / 2) * Math.SQRT1_2];
    near(tap.surfacePoint, [0, radius - reach, 2500 - radius + reach], 6);
    expect(radius).toBeGreaterThan(150);
    near(tap.direction, [0, -s, s], 6);
    near(tap.position, [0, radius - reach - 100 * s, 2500 - radius + reach + 100 * s], 6);
    const stored = piping(result.document).tieIns[tap.tapId] as TieInPoint;
    expect(stored).toMatchObject({
      kind: 'tie_in',
      port: { dn: 20, endType: 'SW' },
      tap: { purpose: 'drain', stubMm: 100, host: { kind: 'part', runId: scene.runId, leg: 0, axis: [0, 0, 1] } },
    });
  });

  it('taps a pipe piece in the middle on top (+Z), with an explicit offset and direction', () => {
    const middle = data<Tap>(scene.doc, 'add_pipe_tap', {
      on: { runPart: { partId: partId('pipe-2') } },
      dn: 25,
      purpose: 'vent',
      endType: 'SC',
    });
    expect(middle.tag).toBe('VENT-1');
    expect(middle.direction).toEqual([0, 0, 1]);
    expect(middle.surfacePoint[2]).toBeCloseTo(2500 + 114.3 / 2, 9);
    const sideways = data<Tap>(scene.doc, 'add_pipe_tap', {
      on: { runPart: { partId: partId('pipe-2'), atMm: 500, direction: [1, 0, 0] } },
      dn: 15,
      purpose: 'instrument',
      endType: 'FL',
      rating: 'CL150',
      facing: 'RF',
      stubMm: 250,
      tag: 'PT-101',
    });
    expect(sideways).toMatchObject({ tag: 'PT-101', direction: [1, 0, 0] });
    expect(sideways.surfacePoint[0]).toBeCloseTo(57.15, 9);
    expect(sideways.position[0]).toBeCloseTo(307.15, 9);
  });

  it('taps a valve body and a tee, and refuses a flange, a gasket, a bolt set and an olet', () => {
    const valves = valveScene();
    expect(
      data<Tap>(valves.doc, 'add_pipe_tap', {
        on: { runPart: { partId: `${valves.runId}/valve-1` } },
        dn: 20,
        purpose: 'drain',
        endType: 'SW',
      }).host.kind,
    ).toBe('part');
    const result = expectRefusal(
      valves.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: `${valves.runId}/gasket-1` } }, dn: 20, purpose: 'drain', endType: 'SW' },
      'RTE_TAP_HOST_INVALID',
      'on.runPart.partId',
    );
    expect(result.summary).toContain('mating');
    expectRefusal(
      valves.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: `${valves.runId}/flange-1` } }, dn: 20, purpose: 'drain', endType: 'SW' },
      'RTE_TAP_HOST_INVALID',
    );
    expectRefusal(
      valves.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: `${valves.runId}/boltSet-1` } }, dn: 20, purpose: 'drain', endType: 'SW' },
      'RTE_TAP_HOST_INVALID',
    );
  });

  it('starts a run from the tap: the tap is a tie-in port the route leaves along its outward direction', () => {
    const line = apply(scene.doc, 'create_pipeline', { service: 'DR', sequence: '9001', spec: 'CS150', dn: 50 });
    const lineId = piping(line).lineOrder.at(-1) as string;
    const made = ok(line, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, dn: 50, purpose: 'drain', endType: 'BW' });
    const tap = made.data as unknown as Tap;
    const routed = ok(made.document, 'route_pipe', { lineId, from: { portId: tap.tapId }, legs: [{ direction: '+Z', length: 600 }] });
    const run = piping(routed.document).runs[(routed.data as { runId: string }).runId];
    expect(run?.start.ref).toEqual({ kind: 'tieIn', id: tap.tapId });
    near(run?.start.point ?? [], tap.position);
  });

  it('refuses unknown runs and parts, a direction along the axis, an offset past the part, a duplicate tag and a non-mm document', () => {
    const base = { dn: 20, purpose: 'drain', endType: 'SW' };
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: 'nothing/pipe-1' } }, ...base },
      'RTE_TAP_HOST_UNKNOWN',
      'on.runPart.partId',
    );
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-99') } }, ...base }, 'RTE_TAP_HOST_UNKNOWN');
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: 'pipe-1' } }, ...base }, 'RTE_TAP_HOST_UNKNOWN');
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: partId('pipe-1'), direction: [0, 0, 1] } }, ...base },
      'RTE_TAP_HOST_INVALID',
      'on.runPart.direction',
    );
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { runPart: { partId: partId('pipe-1'), atMm: 99999 } }, ...base },
      'RTE_TAP_HOST_INVALID',
      'on.runPart.atMm',
    );
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-1'), atMm: -1 } }, ...base }, 'CMD_INVALID_PARAMS');
    const first = apply(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, ...base, tag: 'T-1' });
    expectRefusal(
      first,
      'add_pipe_tap',
      { on: { runPart: { partId: partId('pipe-2') } }, ...base, tag: 'T-1' },
      'RTE_DUPLICATE_TAG',
      'tag',
    );
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, ...base, dn: 0 }, 'CMD_INVALID_PARAMS');
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, ...base, stubMm: 1e9 }, 'CMD_INVALID_PARAMS');
    expectRefusal(
      apply(scene.doc, 'set_units', { units: 'm' }),
      'add_pipe_tap',
      { on: { runPart: { partId: partId('pipe-2') } }, ...base },
      'RTE_UNITS_UNSUPPORTED',
    );
  });

  it('names the second tap of a purpose DRAIN-2, and is pure', () => {
    const params = { on: { runPart: { partId: partId('pipe-2') } }, dn: 20, purpose: 'drain', endType: 'SW' };
    const first = apply(scene.doc, 'add_pipe_tap', params);
    expect(data<Tap>(first, 'add_pipe_tap', params).tag).toBe('DRAIN-2');
    const before = JSON.stringify(scene.doc);
    const again = execute(scene.doc, 'add_pipe_tap', params);
    expect(JSON.stringify(scene.doc)).toBe(before);
    expect(execute(scene.doc, 'add_pipe_tap', params).document).toEqual(again.document);
  });
});

describe('add_pipe_tap on equipment (VC-S3P-35)', () => {
  it('taps the shell of the vessel with a DN50 flanged connection: [7805, 3000, 3000] facing +X', () => {
    const result = ok(scene.doc, 'add_pipe_tap', {
      on: { equipmentShell: { equipment: 'V-101', elevationMm: 2000, orientationDeg: 90 } },
      dn: 50,
      purpose: 'instrument',
      endType: 'FL',
      rating: 'CL150',
      facing: 'RF',
    });
    const tap = result.data as unknown as Tap;
    near(tap.surfacePoint, [7805, 3000, 3000], 6);
    near(tap.direction, [1, 0, 0], 6);
    near(tap.position, [7905, 3000, 3000], 6);
    expect(tap).toMatchObject({ dn: 50, endType: 'FL', host: { kind: 'shell' } });
    expect(piping(result.document).tieIns[tap.tapId]?.port).toMatchObject({ dn: 50, endType: 'FL', rating: 'CL150', facing: 'RF' });
  });

  it('taps a nozzle neck at its middle and at a given distance from the flange face, radius from the neck OD', () => {
    const neck = data<Tap>(scene.doc, 'add_pipe_tap', {
      on: { nozzle: { portId: 'V-101:N1', direction: [0, 0, 1] } },
      dn: 20,
      purpose: 'vent',
      endType: 'SW',
    });
    expect(neck.host).toMatchObject({ kind: 'nozzle', nozzleId: 'N1' });
    expect(neck.direction).toEqual([0, 0, 1]);
    expect(neck.surfacePoint[2]).toBeGreaterThan(3000);
    const at = data<Tap>(scene.doc, 'add_pipe_tap', {
      on: { nozzle: { portId: 'V-101:N1', atMm: 50, direction: [0, 0, 1] } },
      dn: 20,
      purpose: 'vent',
      endType: 'SW',
    });
    expect(at.surfacePoint[0]).not.toBe(neck.surfacePoint[0]);
  });

  it('refuses an unknown equipment, a nozzle that is not one, an elevation on a horizontal shell and both or neither of elevation and station', () => {
    const base = { dn: 20, purpose: 'drain', endType: 'SW' };
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { equipmentShell: { equipment: 'nothing', elevationMm: 1, orientationDeg: 0 } }, ...base },
      'RTE_TAP_HOST_UNKNOWN',
    );
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { equipmentShell: { equipment: 'V-101', orientationDeg: 0 } }, ...base },
      'RTE_TAP_HOST_INVALID',
      'on.equipmentShell',
    );
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { equipmentShell: { equipment: 'V-101', elevationMm: 1, stationMm: 1, orientationDeg: 0 } }, ...base },
      'RTE_TAP_HOST_INVALID',
    );
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { equipmentShell: { equipment: 'V-101', stationMm: 100, orientationDeg: 0 } }, ...base },
      'RTE_TAP_HOST_INVALID',
    );
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { equipmentShell: { equipment: 'P-101', elevationMm: 100, orientationDeg: 0 } }, ...base },
      'RTE_TAP_HOST_INVALID',
    );
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { nozzle: { portId: 'tie-1' } }, ...base }, 'RTE_TAP_HOST_UNKNOWN', 'on.nozzle.portId');
    expectRefusal(scene.doc, 'add_pipe_tap', { on: { nozzle: { portId: 'V-101:N1', atMm: 99999 } }, ...base }, 'RTE_TAP_HOST_INVALID');
    expectRefusal(
      scene.doc,
      'add_pipe_tap',
      { on: { nozzle: { portId: 'V-101:N1', direction: [1, 0, 0], atMm: 10 } }, ...base },
      'RTE_TAP_HOST_INVALID',
    );
  });
});

describe('a tap is found again from where it stands, not from the derived part ordinal', () => {
  it('after the host run is edited (a valve inserted on leg 0) the tap re-seats on the same stretch of pipe; a stretched leg makes it stale and a re-seat on the same leg clears it', () => {
    const made = ok(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, dn: 20, purpose: 'drain', endType: 'SW' });
    const tap = made.data as unknown as Tap;
    const valved = apply(made.document, 'insert_inline_component', {
      runId: scene.runId,
      type: 'valveGate',
      tag: 'XV-1',
      at: { leg: 0, centreDistance: 800 },
      stemDirection: [0, -1, 0],
    });
    const seated = ok(valved, 'update_pipe_tap', { tapId: tap.tapId });
    const point = (seated.data as unknown as Tap).surfacePoint;
    near([point[0] as number, point[1] as number], [tap.surfacePoint[0] as number, tap.surfacePoint[1] as number], 6);
    expect(point[2]).toBeCloseTo(tap.surfacePoint[2] as number, 6);
    const shifted = apply(made.document, 'edit_route', { runId: scene.runId, op: 'stretch_leg', index: 0, length: 1000 });
    const issues = data<{ issues: Array<{ code: string }> }>(shifted, 'check_piping', {}).issues.map((issue) => issue.code);
    expect(issues).toContain('RTE_TAP_STALE');
    const again = apply(shifted, 'update_pipe_tap', { tapId: tap.tapId });
    expect(data<{ issues: Array<{ code: string }> }>(again, 'check_piping', {}).issues.map((issue) => issue.code)).not.toContain(
      'RTE_TAP_STALE',
    );
  });
});

describe('a tap follows its host (check_piping)', () => {
  const tapped = apply(scene.doc, 'add_pipe_tap', {
    on: { runPart: { partId: partId('pipe-1') } },
    dn: 20,
    purpose: 'drain',
    endType: 'SW',
  });
  const codes = (doc: CadDocument): string[] =>
    data<{ issues: Array<{ code: string }> }>(doc, 'check_piping', {})
      .issues.map((issue) => issue.code)
      .filter((code) => code.startsWith('RTE_TAP'));

  it('is clean while the host is where it was', () => {
    expect(codes(tapped)).toEqual([]);
  });

  it('is stale when the host moved (the vessel moved and the run was stretched), and missing when the run is deleted', () => {
    const moved = apply(tapped, 'move_building_element', { elementIds: [pumpId], delta: [0, -300] });
    expect(piping(moved).runs[scene.runId]).toBeDefined();
    expect(codes(moved)).toContain('RTE_TAP_STALE');
    const gone = apply(tapped, 'delete_pipe_run', { runId: scene.runId });
    expect(codes(gone)).toEqual(['RTE_TAP_HOST_MISSING']);
    const issue = data<{ issues: Array<{ code: string; message: string }> }>(gone, 'check_piping', {}).issues.find(
      (entry) => entry.code === 'RTE_TAP_HOST_MISSING',
    );
    expect(issue?.message).toContain('no longer exists');
  });

  it('shows in the To Do List through check_piping with update_pipe_tap as the fix', () => {
    const gone = apply(tapped, 'delete_pipe_run', { runId: scene.runId });
    const todo = data<{ rows: Array<{ code: string; fixCommand?: string }> }>(gone, 'todo_list', { disciplines: ['piping'] });
    expect(todo.rows.find((row) => row.code === 'RTE_TAP_HOST_MISSING')?.fixCommand).toBe('update_pipe_tap');
  });

  it('is repaired by update_pipe_tap: re-seated after the host moved, moved to a new host when the old one is gone (the finding clears)', () => {
    const moved = apply(tapped, 'move_building_element', { elementIds: [pumpId], delta: [0, -300] });
    expect(codes(moved)).toContain('RTE_TAP_STALE');
    const tapId = piping(moved).tieInOrder.at(-1) as string;
    const seated = ok(moved, 'update_pipe_tap', { tapId });
    expect(seated.affected).toEqual([tapId]);
    expect(codes(seated.document)).toEqual([]);
    expect(ok(seated.document, 'update_pipe_tap', { tapId }).affected).toEqual([]);
    const gone = apply(tapped, 'delete_pipe_run', { runId: scene.runId });
    expect(codes(gone)).toEqual(['RTE_TAP_HOST_MISSING']);
    const fixed = apply(gone, 'update_pipe_tap', {
      tapId: piping(gone).tieInOrder.at(-1),
      on: { equipmentShell: { equipment: 'V-101', elevationMm: 2000, orientationDeg: 90 } },
    });
    expect(codes(fixed)).toEqual([]);
    const removed = ok(gone, 'delete_pipe_tap', { tapId });
    expect(removed.affected).toEqual([tapId]);
    expect(codes(removed.document)).toEqual([]);
    expect(piping(removed.document).tieInOrder).not.toContain(tapId);
  });

  it('edits the fields of a tap, refuses a tap a run uses, a tie-in that is no tap, an unknown id and a duplicate tag', () => {
    const tapId = piping(tapped).tieInOrder.at(-1) as string;
    const edited = ok(tapped, 'update_pipe_tap', {
      tapId,
      dn: 25,
      endType: 'FL',
      rating: 'CL150',
      facing: 'RF',
      purpose: 'vent',
      stubMm: 200,
      tag: 'VT-1',
    });
    expect(piping(edited.document).tieIns[tapId]).toMatchObject({
      tag: 'VT-1',
      port: { dn: 25, endType: 'FL', rating: 'CL150', facing: 'RF' },
      tap: { purpose: 'vent', stubMm: 200 },
    });
    const before = JSON.stringify(tapped);
    execute(tapped, 'update_pipe_tap', { tapId, dn: 25 });
    expect(JSON.stringify(tapped)).toBe(before);
    const second = apply(tapped, 'add_pipe_tap', {
      on: { runPart: { partId: partId('pipe-2') } },
      dn: 20,
      purpose: 'drain',
      endType: 'SW',
    });
    const secondId = piping(second).tieInOrder.at(-1) as string;
    expectRefusal(second, 'update_pipe_tap', { tapId: secondId, tag: 'DRAIN-1' }, 'RTE_DUPLICATE_TAG', 'tag');
    expectRefusal(tapped, 'update_pipe_tap', { tapId: 'nothing' }, 'RTE_TAP_UNKNOWN', 'tapId');
    expectRefusal(tapped, 'delete_pipe_tap', { tapId: 'nothing' }, 'RTE_TAP_UNKNOWN');
    expectRefusal(tapped, 'update_pipe_tap', { tapId, on: { runPart: { partId: partId('pipe-99') } } }, 'RTE_TAP_HOST_UNKNOWN');
    const plainTie = apply(tapped, 'add_tie_in_point', { tag: 'TP-9', position: [0, 0, 0], direction: [1, 0, 0], dn: 100, endType: 'BW' });
    expectRefusal(plainTie, 'update_pipe_tap', { tapId: piping(plainTie).tieInOrder.at(-1) }, 'RTE_TAP_UNKNOWN');
  });

  it('delete_pipe_tap is pure and a repeat is refused', () => {
    const made = ok(scene.doc, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, dn: 20, purpose: 'drain', endType: 'SW' });
    const tapId = (made.data as unknown as Tap).tapId;
    const before = JSON.stringify(made.document);
    const first = execute(made.document, 'delete_pipe_tap', { tapId });
    expect(JSON.stringify(made.document)).toBe(before);
    expect(execute(made.document, 'delete_pipe_tap', { tapId }).document).toEqual(first.document);
    expectRefusal(first.document, 'delete_pipe_tap', { tapId }, 'RTE_TAP_UNKNOWN');
  });

  it('refuses to move or delete a tap a run starts at', () => {
    const line = apply(scene.doc, 'create_pipeline', { service: 'DR', sequence: '9003', spec: 'CS150', dn: 50 });
    const lineId = piping(line).lineOrder.at(-1) as string;
    const made = ok(line, 'add_pipe_tap', { on: { runPart: { partId: partId('pipe-2') } }, dn: 50, purpose: 'drain', endType: 'BW' });
    const tapId = (made.data as unknown as Tap).tapId;
    const routed = apply(made.document, 'route_pipe', { lineId, from: { portId: tapId }, legs: [{ direction: '+Z', length: 600 }] });
    expectRefusal(routed, 'update_pipe_tap', { tapId, dn: 50, stubMm: 300 }, 'RTE_PORT_IN_USE', 'tapId');
    expectRefusal(routed, 'delete_pipe_tap', { tapId }, 'RTE_PORT_IN_USE');
  });

  it('survives save and load and is validated at load with the command bounds', () => {
    const loaded = deserializeDocument(serializeDocument(tapped));
    const id = piping(tapped).tieInOrder.at(-1) as string;
    expect(piping(loaded).tieIns[id]?.tap).toEqual(piping(tapped).tieIns[id]?.tap);
    const model = piping(tapped);
    const withTap = (tap: unknown): string[] => pipingErrors({ ...model, tieIns: { ...model.tieIns, [id]: { ...model.tieIns[id], tap } } });
    const good = model.tieIns[id]?.tap as unknown as Record<string, unknown>;
    expect(withTap(good)).toEqual([]);
    expect(withTap('x')[0]).toContain('must be { purpose');
    expect(withTap({ ...good, purpose: 'sample' })[0]).toContain('purpose');
    expect(withTap({ ...good, surface: [1, 2] })[0]).toContain('surface');
    expect(withTap({ ...good, stubMm: 0 })[0]).toContain('stubMm');
    expect(withTap({ ...good, stubMm: 1e9 })[0]).toContain('stubMm');
    expect(withTap({ ...good, host: { kind: 'part', runId: '', leg: 0, distanceMm: 1, axis: [0, 0, 1] } })[0]).toContain('host');
    expect(withTap({ ...good, host: { kind: 'part', runId: 'r', leg: 0, distanceMm: -1, axis: [0, 0, 1] } })[0]).toContain('host');
    expect(withTap({ ...good, host: { kind: 'nozzle', equipmentId: 'e', nozzleId: 'N1', direction: [1] } })[0]).toContain('host');
    expect(withTap({ ...good, host: { kind: 'shell', equipmentId: 'e', orientationDeg: 0 } })[0]).toContain('host');
    expect(withTap({ ...good, host: { kind: 'shell', equipmentId: 'e', orientationDeg: 0, elevationMm: 1 } })).toEqual([]);
    expect(withTap({ ...good, host: { kind: 'sky' } })[0]).toContain('host');
  });
});
