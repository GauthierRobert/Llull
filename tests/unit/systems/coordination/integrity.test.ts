/** Coordination M1: check_integrity and repair_integrity (FR-S3P-28, VC-S3P-26). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { BuildingElement, BuildingModel } from '@aec/building/types';
import { getPlantData, withPlantData, copyObject } from '@aec/plant/data/model';
import { getPiping, withPiping } from '@aec/plant/piping/model';
import { withCoordination } from '@aec/systems/coordination/model';
import { applyAction } from '@aec/systems/coordination/integrity/repair';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { libraryDocument } from '../../plant/data/dataFixtures';
import { routedPumpToVessel } from '../../plant/piping/rteFixtures';

interface Row {
  code: string;
  objectIds: string[];
  message: string;
  repairable: boolean;
  action?: string;
}
interface Check {
  total: number;
  findings: Row[];
  counts: { byCode: Record<string, number> };
  replayChecked: boolean;
}
interface Repair {
  applied: boolean;
  actions: Array<{ action: string; code: string; objectIds: string[]; description: string }>;
  unrepaired: Row[];
  remaining: { total: number; byCode: Record<string, number> };
  failed: Array<{ description: string; reason: string }>;
}
const check = (doc: CadDocument, params: Record<string, unknown> = {}): Check => data<Check>(doc, 'check_integrity', params);
const repair = (doc: CadDocument, params: Record<string, unknown> = {}): Repair => data<Repair>(doc, 'repair_integrity', params);

const withBuilding = (doc: CadDocument, edit: (building: BuildingModel) => BuildingModel): CadDocument => ({
  ...doc,
  building: edit(doc.building as BuildingModel),
});
const withoutElement = (doc: CadDocument, id: string): CadDocument =>
  withBuilding(doc, (building) => {
    const { [id]: removed, ...elements } = building.elements;
    expect(removed).toBeDefined();
    return { ...building, elements, elementOrder: building.elementOrder.filter((entry) => entry !== id) };
  });
const elementIdOf = (doc: CadDocument, prefix: string): string =>
  Object.keys(doc.building?.elements ?? {}).find((key) => key.startsWith(prefix)) as string;

/** The VC-S3P-26 fixture: SC-S3P-07 routed scene, a run end on a deleted nozzle of V-101, a tag whose pump is deleted. */
function handEdited(): { doc: CadDocument; vessel: string; runId: string; pumpB: string; objectId: string } {
  const scene = routedPumpToVessel();
  let doc = apply(scene.doc, 'define_plant_hierarchy', {
    nodes: [
      { code: 'S1', kind: 'site', name: 'Site 1' },
      { code: 'P1', kind: 'plant', name: 'Plant', parent: 'S1' },
      { code: 'U10', kind: 'unit', name: 'Unit', parent: 'P1', properties: { areaNumber: '1' } },
    ],
  });
  doc = apply(doc, 'load_plant_class_library', { library: 'llull-default-process' });
  doc = apply(doc, 'add_equipment', { name: 'Pump B', mark: 'P-102', location: [0, 5000], size: [1000, 500, 800] });
  const pumpB = Object.keys(doc.building?.elements ?? {})
    .filter((key) => key.startsWith('equipment'))
    .at(-1) as string;
  const assigned = ok(doc, 'assign_plant_object', { target: pumpB, className: 'CentrifugalPump', hierarchy: 'U10', tagFields: { seq: 2 } });
  doc = assigned.document;
  const objectId = (assigned.data as { objectId: string }).objectId;
  const vessel = elementIdOf(doc, 'equipment-2');
  doc = withBuilding(withoutElement(doc, pumpB), (building) => {
    const element = building.elements[vessel] as BuildingElement & { plant?: { nozzles: Array<{ mark: string }> } };
    const plant = element.plant;
    if (plant === undefined) throw new Error('vessel without plant data');
    const edited = { ...element, plant: { ...plant, nozzles: plant.nozzles.filter((nozzle) => nozzle.mark !== 'N1') } };
    return { ...building, elements: { ...building.elements, [vessel]: edited as BuildingElement } };
  });
  return { doc, vessel, runId: scene.runId, pumpB, objectId };
}

describe('check_integrity (VC-S3P-26)', () => {
  it('finds the run end on a deleted nozzle and the tag with no object, nothing else', () => {
    const { doc, runId, objectId } = handEdited();
    const result = check(doc);
    expect(result.counts.byCode).toEqual({ INT_DANGLING_PORT: 1, INT_ORPHAN_TAG: 1 });
    expect(result.total).toBe(2);
    expect(result.findings.find((row) => row.code === 'INT_DANGLING_PORT')).toMatchObject({
      objectIds: [runId],
      repairable: true,
      action: 'clear_run_end_ref',
    });
    expect(result.findings.find((row) => row.code === 'INT_ORPHAN_TAG')).toMatchObject({
      objectIds: [objectId],
      repairable: true,
      action: 'remove_plant_object',
    });
    expect(result.replayChecked).toBe(false);
  });

  it('is clean on documents built by commands, with the replay equal (replayEqual)', () => {
    const { doc } = routedPumpToVessel();
    const result = check(doc, { replay: true });
    expect(result).toMatchObject({ total: 0, findings: [], replayChecked: true });
    expect(ok(doc, 'check_integrity', {}).summary).toContain('clean');
    expect(check(createEmptyDocument(), { replay: true }).total).toBe(0);
  });

  it('reports INT_REPLAY_DIFF when the document holds what its history cannot reproduce (a hand edit)', () => {
    const { doc } = handEdited();
    const result = check(doc, { replay: true });
    expect(result.counts.byCode['INT_REPLAY_DIFF']).toBe(1);
    expect(result.findings.find((row) => row.code === 'INT_REPLAY_DIFF')?.repairable).toBe(false);
  });

  it('reports INT_DUPLICATE_TAG without a repair', () => {
    const base = libraryDocument();
    let doc = apply(base, 'add_equipment', { name: 'A', mark: 'EQ-1', location: [0, 0], size: [1000, 500, 800] });
    doc = apply(doc, 'add_equipment', { name: 'B', mark: 'EQ-2', location: [3000, 0], size: [1000, 500, 800] });
    const ids = Object.keys(doc.building?.elements ?? {}).filter((key) => key.startsWith('equipment'));
    for (const [index, id] of ids.entries())
      doc = apply(doc, 'assign_plant_object', {
        target: id,
        className: 'CentrifugalPump',
        hierarchy: 'U10',
        tagFields: { seq: index + 1 },
      });
    const data0 = getPlantData(doc);
    const [first, second] = data0.objectOrder.map((id) => data0.objects[id]);
    doc = withPlantData(doc, {
      ...data0,
      objects: {
        ...data0.objects,
        [second?.id as string]: copyObject(second as NonNullable<typeof second>, { tag: first?.tag as string }),
      },
    });
    const result = check(doc);
    expect(result.counts.byCode).toEqual({ INT_DUPLICATE_TAG: 1 });
    expect(result.findings[0]).toMatchObject({ repairable: false, objectIds: [first?.id, second?.id] });
    expect(repair(doc, { apply: true })).toMatchObject({ actions: [], remaining: { total: 1 } });
    expect(repair(doc).unrepaired).toHaveLength(1);
  });

  it('reports dangling port references of every kind and a run of a missing line', () => {
    const { doc, runId } = routedPumpToVessel();
    const piping = getPiping(doc);
    const run = piping.runs[runId];
    if (run === undefined) throw new Error('no run');
    const broken = (ref: unknown, lineId = run.lineId): CadDocument =>
      withPiping(doc, { ...piping, runs: { ...piping.runs, [runId]: { ...run, lineId, start: { ...run.start, ref: ref as never } } } });
    expect(check(broken({ kind: 'tieIn', id: 'tie-9' })).findings[0]?.message).toContain('tie-in tie-9');
    expect(check(broken({ kind: 'runEnd', runId: 'run-9', end: 'end' })).findings[0]?.message).toContain('run run-9');
    expect(check(broken({ kind: 'branch', runId, branchId: 'branch-9' })).findings[0]?.message).toContain('branch branch-9');
    expect(check(broken({ kind: 'nozzle', equipmentId: 'equipment-9', nozzleId: 'N1' })).findings[0]?.message).toContain(
      'equipment equipment-9',
    );
    expect(check(broken({ kind: 'nozzle', equipmentId: elementIdOf(doc, 'equipment-1'), nozzleId: 'N9' })).findings[0]?.message).toContain(
      'no nozzle N9',
    );
    const orphanRun = check(broken(run.start.ref, 'line-9'));
    expect(orphanRun.findings).toEqual([expect.objectContaining({ code: 'INT_DANGLING_HOST', repairable: false, objectIds: [runId] })]);
    expect(repair(broken(run.start.ref, 'line-9')).unrepaired).toHaveLength(1);
  });

  it('reports a dangling line link, the status of a deleted object, a hosted element and a support on a missing member', () => {
    const base = libraryDocument();
    let doc = apply(base, 'add_equipment', { name: 'A', mark: 'EQ-1', location: [0, 0], size: [1000, 500, 800] });
    const id = elementIdOf(doc, 'equipment');
    doc = apply(doc, 'assign_plant_object', { target: id, className: 'CentrifugalPump', hierarchy: 'U10', tagFields: { seq: 1 } });
    const plant = getPlantData(doc);
    const objectId = plant.objectOrder[0] as string;
    const linked = withPlantData(doc, {
      ...plant,
      objects: {
        ...plant.objects,
        [objectId]: { ...(plant.objects[objectId] as NonNullable<(typeof plant.objects)[string]>), lineId: 'plantobj-99.1' },
      },
    });
    expect(check(linked).findings).toEqual([expect.objectContaining({ code: 'INT_DANGLING_HOST', action: 'clear_line_link' })]);
    const repaired = apply(linked, 'repair_integrity', { apply: true });
    expect(getPlantData(repaired).objects[objectId]?.lineId).toBeUndefined();
    expect(check(repaired).total).toBe(0);

    const stale = withCoordination(doc, {
      version: 1,
      status: { 'gone-1': { state: 'approved', reason: 'r', byRole: 'reviewer', step: 1 } },
    });
    expect(check(stale).findings).toEqual([
      expect.objectContaining({ code: 'INT_DANGLING_HOST', objectIds: ['gone-1'], action: 'remove_status' }),
    ]);
    expect(apply(stale, 'repair_integrity', { apply: true }).systems?.coordination?.status).toEqual({});

    let walls = apply(apply(createEmptyDocument(), 'add_level', { name: 'G', elevation: 0, height: 3000 }), 'draw_walls', {
      points: [
        [0, 0],
        [4000, 0],
      ],
    });
    walls = apply(walls, 'add_door', { wallId: 'wall-1', offset: 1000, width: 900 });
    const doorless = withoutElement(walls, 'wall-1');
    const hosted = check(doorless);
    expect(hosted.findings).toEqual([expect.objectContaining({ code: 'INT_DANGLING_HOST', action: 'remove_building_element' })]);
    const removed = repair(doorless, { apply: true });
    expect(removed.actions.map((entry) => entry.action)).toEqual(['remove_building_element']);
    expect(removed.remaining.total).toBe(0);
  });

  it('unattaches a pipe support whose steel member is gone and removes one whose pipe is gone', () => {
    const scene = routedPumpToVessel();
    const beam = apply(scene.doc, 'add_steel_member', {
      role: 'beam',
      start: [-1000, 1500, 2330],
      end: [1000, 1500, 2330],
      profile: 'IPE200',
    });
    const supported = apply(beam, 'add_pipe_support', { runId: scene.runId, at: [[0, 1500, 2500]], type: 'shoe' });
    const supportId = elementIdOf(supported, 'pipeSupport');
    const memberId = (supported.building?.elements[supportId] as { memberId: string | null }).memberId;
    expect(memberId).toEqual(expect.stringMatching(/^member-|^steel/));
    expect(check(supported).total).toBe(0);
    const orphaned = withoutElement(supported, memberId as string);
    expect(check(orphaned).findings).toEqual([
      expect.objectContaining({ code: 'INT_DANGLING_HOST', objectIds: [supportId], action: 'clear_support_member' }),
    ]);
    const done = apply(orphaned, 'repair_integrity', { apply: true });
    expect((done.building?.elements[supportId] as { memberId: string | null }).memberId).toBeNull();
    expect(check(done).total).toBe(0);
    const runless = withPiping(supported, { ...getPiping(supported), runs: {}, runOrder: [] });
    expect(check(runless).findings.map((row) => row.action)).toEqual(['remove_building_element']);
  });

  it('is pure and never throws on an empty document', () => {
    const { doc } = handEdited();
    expectPure(doc, () => execute(doc, 'check_integrity', {}));
    expectPure(doc, () => execute(doc, 'repair_integrity', { apply: true }));
  });
});

describe('repair_integrity (VC-S3P-26)', () => {
  it('dry run lists the two actions and changes nothing; apply makes them: afterRepair 0, a feature step recorded', () => {
    const { doc, runId, objectId } = handEdited();
    const dry = execute(doc, 'repair_integrity', {});
    expect(dry.document).toBe(doc);
    expect(dry.affected).toEqual([]);
    const plan = dry.data as Repair;
    expect(plan).toMatchObject({ applied: false, remaining: { total: 2 }, failed: [] });
    expect(plan.actions.map((entry) => entry.action)).toEqual(['clear_run_end_ref', 'remove_plant_object']);
    expect(plan.actions).toHaveLength(2);
    const done = execute(doc, 'repair_integrity', { apply: true });
    expect(done.rejected).toBeUndefined();
    const result = done.data as Repair;
    expect(result).toMatchObject({ applied: true, remaining: { total: 0, byCode: {} }, failed: [] });
    expect(result.actions).toHaveLength(2);
    expect(done.affected).toEqual([runId, objectId]);
    expect(done.document.featureHistory.at(-1)?.name).toBe('repair_integrity');
    expect(check(done.document).total).toBe(0);
    expect(getPiping(done.document).runs[runId]?.end.ref).toBeUndefined();
    expect(getPiping(done.document).runs[runId]?.end.point).toEqual(getPiping(doc).runs[runId]?.end.point);
    expect(getPlantData(done.document).objects[objectId]).toBeUndefined();
    expect(getPlantData(done.document).objectOrder).not.toContain(objectId);
  });

  it('filters by action name and refuses an unknown one', () => {
    const { doc } = handEdited();
    const only = repair(doc, { apply: true, actions: ['remove_plant_object'] });
    expect(only.actions.map((entry) => entry.action)).toEqual(['remove_plant_object']);
    expect(only.remaining.byCode).toEqual({ INT_DANGLING_PORT: 1 });
    expectRefusal(doc, 'repair_integrity', { actions: ['format_disk'] }, 'INT_ACTION_UNKNOWN', 'actions');
  });

  it('applies nothing and records no step when the document is clean', () => {
    const { doc } = routedPumpToVessel();
    const result = execute(doc, 'repair_integrity', { apply: true });
    expect(result.document).toBe(doc);
    expect(result.summary).toContain('0 action(s) applied');
  });

  it('re-links an orphan tag by its tag to the single unclaimed model object of the same kind', () => {
    const base = libraryDocument();
    let doc = apply(base, 'add_equipment', { name: 'A', mark: 'EQ-1', location: [0, 0], size: [1000, 500, 800] });
    const first = elementIdOf(doc, 'equipment');
    doc = apply(doc, 'assign_plant_object', { target: first, className: 'CentrifugalPump', hierarchy: 'U10', tagFields: { seq: 1 } });
    const tag = getPlantData(doc).objects[getPlantData(doc).objectOrder[0] as string]?.tag as string;
    const reborn = withBuilding(doc, (building) => {
      const element = building.elements[first] as BuildingElement;
      const { [first]: removed, ...rest } = building.elements;
      expect(removed).toBeDefined();
      return {
        ...building,
        elements: { ...rest, 'equipment-77': { ...element, id: 'equipment-77', mark: tag } as BuildingElement },
        elementOrder: ['equipment-77'],
      };
    });
    const found = check(reborn);
    expect(found.findings).toEqual([expect.objectContaining({ code: 'INT_ORPHAN_TAG', action: 'relink_plant_object' })]);
    const done = apply(reborn, 'repair_integrity', { apply: true });
    const object = getPlantData(done).objects[getPlantData(done).objectOrder[0] as string];
    expect(object?.target).toEqual({ kind: 'buildingElement', id: 'equipment-77' });
    expect(check(done).total).toBe(0);
  });

  it('removing an orphan plant object also clears the links that named it (repeated passes)', () => {
    const { doc, objectId } = handEdited();
    const plant = getPlantData(doc);
    const other = plant.objectOrder.find((id) => id !== objectId) as string | undefined;
    const target = other ?? objectId;
    const linked =
      other === undefined
        ? doc
        : withPlantData(doc, {
            ...plant,
            objects: {
              ...plant.objects,
              [other]: { ...(plant.objects[other] as NonNullable<(typeof plant.objects)[string]>), lineId: objectId },
            },
          });
    const done = apply(linked, 'repair_integrity', { apply: true });
    expect(check(done).total).toBe(0);
    expect(target).toBeDefined();
  });

  it('reports an action that cannot be made and leaves the rest', () => {
    const { doc } = routedPumpToVessel();
    expect(applyAction(doc, { kind: 'clear_run_end_ref', runId: 'run-0', end: 'start' }, undefined)).toContain('run-0');
    expect(applyAction(doc, { kind: 'clear_support_member', elementId: 'nothing' }, undefined)).toContain('not a pipe support');
    expect(applyAction(doc, { kind: 'remove_building_element', elementId: 'nothing' }, undefined)).toBe(doc);
    expect(applyAction(doc, { kind: 'remove_plant_object', objectId: 'nothing' }, undefined)).toBe(doc);
    expect(applyAction(doc, { kind: 'remove_status', objectId: 'nothing' }, undefined)).toBe(doc);
    expect(applyAction(doc, { kind: 'clear_line_link', objectId: 'nothing' }, undefined)).toBe(doc);
    expect(applyAction(doc, { kind: 'relink_plant_object', objectId: 'nothing', provider: 'pipeLine', targetId: 'x' }, undefined)).toBe(
      doc,
    );
  });
});

describe('repair_integrity with locked objects', () => {
  it('reports the action on a locked object as failed (locked) and applies the rest', () => {
    const { doc, objectId } = handEdited();
    const locked = apply(doc, 'set_object_status', {
      objectIds: [getPiping(doc).lineOrder[0] as string],
      state: 'in_review',
      role: 'designer',
      reason: 'checking',
    });
    const done = execute(locked, 'repair_integrity', { apply: true });
    expect(done.rejected, done.summary + JSON.stringify(done.error)).toBeUndefined();
    const result = done.data as Repair;
    expect(result.actions.map((entry) => entry.action)).toEqual(['remove_plant_object']);
    expect(result.failed).toEqual([expect.objectContaining({ reason: 'locked (in_review)' })]);
    expect(result.remaining.byCode).toEqual({ INT_DANGLING_PORT: 1 });
    expect(getPlantData(done.document).objects[objectId]).toBeUndefined();
  });
});
