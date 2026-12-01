/** Coordination M1: set_object_status, the transition table and the object lock guard (FR-S3P-30, VC-S3P-24). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { timeBudgetMs } from '../../../helpers/timeBudget';
import { objectLockGuard } from '@aec/systems/coordination/lockGuard';
import { getCoordination, statusOf, withCoordination } from '@aec/systems/coordination/model';
import { resolveObject } from '@aec/systems/coordination/resolve';
import { judgeTransition } from '@aec/systems/coordination/transitions';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { add } from '../../../helpers/addEntity';
import { libraryDocument } from '../../plant/data/dataFixtures';
import { routedPumpToVessel } from '../../plant/piping/rteFixtures';

const status = (objectIds: string[], state: string, role = 'reviewer', reason = 'because'): unknown => ({ objectIds, state, role, reason });

function boxDocument(): { doc: CadDocument; id: string; other: string } {
  const first = add(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
  const second = add(first.doc, 'add_box', { size: [5, 5, 5], position: [50, 0, 0] });
  return { doc: second.doc, id: first.id, other: second.id };
}

describe('set_object_status', () => {
  it('records state, reason, role and the step counter of the document, keyed by the entity id', () => {
    const { doc, id } = boxDocument();
    const result = ok(doc, 'set_object_status', status([id], 'in_review', 'designer', 'ready for review'));
    expect(result.affected).toEqual([id]);
    expect(result.data).toEqual({ statuses: [{ objectId: id, from: 'working', to: 'in_review', role: 'designer' }] });
    expect(statusOf(getCoordination(result.document), id)).toEqual({
      state: 'in_review',
      reason: 'ready for review',
      byRole: 'designer',
      step: doc.nextStepNumber,
    });
    expect(result.document.featureHistory.at(-1)?.name).toBe('set_object_status');
  });

  it('is pure: the input document is untouched and a second run gives the same result', () => {
    const { doc, id } = boxDocument();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'set_object_status', status([id], 'approved'));
    expect(JSON.stringify(doc)).toBe(before);
    expect(execute(doc, 'set_object_status', status([id], 'approved')).document).toEqual(first.document);
  });

  it('resolves a plant tag to the model object and a plant object id to the same canonical id', () => {
    const scene = routedPumpToVessel();
    const byTag = ok(scene.doc, 'set_object_status', status(['V-101'], 'approved'));
    const id = byTag.affected[0] as string;
    expect(id).toMatch(/^equipment-/);
    const classified = apply(libraryDocument(), 'add_equipment', { name: 'Pump A', mark: 'X-1', location: [0, 0], size: [1000, 500, 800] });
    const element = Object.keys(classified.building?.elements ?? {}).find((key) => key.startsWith('equipment')) as string;
    const assigned = ok(classified, 'assign_plant_object', {
      target: element,
      className: 'CentrifugalPump',
      hierarchy: 'U10',
      tagFields: { seq: 1 },
    });
    const objectId = (assigned.data as { objectId: string }).objectId;
    const tag = (assigned.data as { tag: string }).tag;
    expect(ok(assigned.document, 'set_object_status', status([objectId], 'in_review')).affected).toEqual([element]);
    expect(ok(assigned.document, 'set_object_status', status([tag], 'in_review')).affected).toEqual([element]);
  });

  it('sets several objects at once and an object named twice once', () => {
    const { doc, id, other } = boxDocument();
    const result = ok(doc, 'set_object_status', status([id, other, id], 'in_review', 'designer'));
    expect(result.affected).toEqual([id, other]);
  });

  it('refuses unknown objects, ambiguous or reserved names, a blank reason, a missing reviewer and illegal transitions (document unchanged)', () => {
    const { doc, id } = boxDocument();
    expectRefusal(doc, 'set_object_status', status(['nothing'], 'approved'), 'S3P_OBJECT_UNKNOWN', 'objectIds');
    expectRefusal(doc, 'set_object_status', status(['constructor'], 'approved'), 'CMD_RESERVED_ID');
    expect(resolveObject(doc, 'valueOf')).toMatchObject({ ok: false, code: 'S3P_OBJECT_UNKNOWN' });
    expect(resolveObject(doc, '')).toMatchObject({ ok: false });
    expectRefusal(doc, 'set_object_status', status([id], 'approved', 'reviewer', '   '), 'S3P_STATUS_REASON', 'reason');
    expectRefusal(doc, 'set_object_status', status([id], 'approved', 'designer'), 'S3P_STATUS_ROLE', 'role');
    expectRefusal(doc, 'set_object_status', status([id], 'working'), 'S3P_STATUS_TRANSITION', 'state');
    expectRefusal(doc, 'set_object_status', status([id], 'rejected', 'reviewer'), 'S3P_STATUS_TRANSITION');
    const approved = apply(doc, 'set_object_status', status([id], 'approved'));
    expectRefusal(approved, 'set_object_status', status([id], 'working', 'designer'), 'S3P_STATUS_ROLE');
    expectRefusal(approved, 'set_object_status', status([id], 'in_review'), 'S3P_STATUS_TRANSITION');
    expectRefusal(doc, 'set_object_status', { objectIds: [], state: 'approved', role: 'reviewer', reason: 'x' }, 'CMD_INVALID_PARAMS');
  });

  it('is all-or-nothing: one unknown object in the batch leaves every status unset', () => {
    const { doc, id } = boxDocument();
    expectRefusal(doc, 'set_object_status', status([id, 'nothing'], 'approved'), 'S3P_OBJECT_UNKNOWN');
  });

  it('judges the transition table: reviewer-only approve / leave approved, the rest open to both roles', () => {
    expect(judgeTransition('working', 'in_review', 'designer')).toBe('ok');
    expect(judgeTransition('in_review', 'rejected', 'designer')).toBe('ok');
    expect(judgeTransition('rejected', 'in_review', 'designer')).toBe('ok');
    expect(judgeTransition('in_review', 'approved', 'designer')).toBe('role');
    expect(judgeTransition('approved', 'working', 'designer')).toBe('role');
    expect(judgeTransition('approved', 'working', 'reviewer')).toBe('ok');
    expect(judgeTransition('rejected', 'approved', 'reviewer')).toBe('illegal');
    expect(judgeTransition('working', 'rejected', 'reviewer')).toBe('illegal');
  });
});

describe('the object lock guard', () => {
  it('refuses a command that changes or removes a locked entity, with the document unchanged, and allows it again once working', () => {
    const { doc, id, other } = boxDocument();
    const locked = apply(doc, 'set_object_status', status([id], 'in_review', 'designer'));
    const moved = expectRefusal(locked, 'move_entities', { ids: [id], delta: [1, 0, 0] }, 'S3P_OBJECT_LOCKED');
    expect(moved.error?.ids).toEqual([id]);
    expect(moved.summary).toContain('in_review');
    expectRefusal(locked, 'delete_entities', { ids: [id] }, 'S3P_OBJECT_LOCKED');
    expect(ok(locked, 'move_entities', { ids: [other], delta: [1, 0, 0] }).affected).toEqual([other]);
    const reopened = apply(locked, 'set_object_status', status([id], 'working', 'designer'));
    expect(ok(reopened, 'move_entities', { ids: [id], delta: [1, 0, 0] }).rejected).toBeUndefined();
  });

  it('locks a plant object by tag: its building element cannot be edited, the run of an unlocked line follows the other end', () => {
    const scene = routedPumpToVessel();
    const locked = apply(scene.doc, 'set_object_status', status(['V-101'], 'approved'));
    expectRefusal(locked, 'update_equipment_parameters', { equipment: 'V-101', set: { location: [7500, 3000] } }, 'S3P_OBJECT_LOCKED');
    const pump = ok(locked, 'move_building_element', {
      elementIds: [Object.keys(locked.building?.elements ?? {})[0] as string],
      delta: [0, -300],
    });
    expect(pump.rejected).toBeUndefined();
    expect(pump.summary).toContain('re-routed');
  });

  it('locks a routed line with its runs: moving the pump that the run follows is refused while the line is approved', () => {
    const scene = routedPumpToVessel();
    const locked = apply(scene.doc, 'set_object_status', status([scene.line], 'approved'));
    const refused = expectRefusal(
      locked,
      'update_equipment_parameters',
      { equipment: 'V-101', set: { location: [7500, 3000] } },
      'S3P_OBJECT_LOCKED',
    );
    expect(refused.error?.ids).toEqual([scene.line]);
    expect(refused.summary).toContain(scene.line);
  });

  it('exempts set_object_status, whole-document replacement and history replay', () => {
    const { doc, id } = boxDocument();
    const locked = apply(doc, 'set_object_status', status([id], 'approved'));
    expect(ok(locked, 'set_object_status', status([id], 'working')).rejected).toBeUndefined();
    const replayed = ok(locked, 'replay_history', {});
    expect(replayed.rejected).toBeUndefined();
    expect(getCoordination(replayed.document).status[id]?.state).toBe('approved');
    expect(ok(locked, 'clear_document', {}).rejected).toBeUndefined();
  });

  it('a lock added after the steps were recorded never refuses their replay, but a history edit of the locked object is refused', () => {
    const { doc, id } = boxDocument();
    const moved = apply(doc, 'move_entities', { ids: [id], delta: [3, 0, 0] });
    const locked = apply(moved, 'set_object_status', status([id], 'approved'));
    expect(ok(locked, 'replay_history', {}).rejected).toBeUndefined();
    const step = locked.featureHistory.find((entry) => entry.name === 'move_entities') as { id: string };
    expectRefusal(locked, 'edit_step_params', { stepId: step.id, params: { ids: [id], delta: [9, 0, 0] } }, 'S3P_OBJECT_LOCKED');
    expectRefusal(locked, 'delete_step', { stepId: step.id }, 'S3P_OBJECT_LOCKED');
  });

  it('is one slice lookup when nothing is locked', () => {
    const { doc, id } = boxDocument();
    const working = apply(apply(doc, 'set_object_status', status([id], 'in_review')), 'set_object_status', status([id], 'working'));
    expect(ok(working, 'move_entities', { ids: [id], delta: [1, 0, 0] }).rejected).toBeUndefined();
  });
});

describe('the lock guard on plans and history edits (review round 1)', () => {
  const approve = (doc: CadDocument, id: string): CadDocument => apply(doc, 'set_object_status', status([id], 'approved'));

  it('lets one build_project reopen, edit and resubmit an approved object, and still judges each inner step', () => {
    const { doc, id } = boxDocument();
    const approved = approve(doc, id);
    const reopen = { command: 'set_object_status', params: status([id], 'working') };
    const move = { command: 'move_entities', params: { ids: [id], delta: [1, 0, 0] } };
    const resubmit = { command: 'set_object_status', params: status([id], 'approved') };
    const plan = (actions: unknown[]): ReturnType<typeof execute> => execute(approved, 'build_project', { actions, onError: 'abort' });
    expect(plan([reopen, move]).rejected).toBeUndefined();
    const full = plan([reopen, move, resubmit]);
    expect(full.rejected, full.summary + JSON.stringify(full.error)).toBeUndefined();
    expect(getCoordination(full.document).status[id]?.state).toBe('approved');
    expect((plan([move]).data as { ok: boolean }).ok).toBe(false);
    expect((plan([reopen, resubmit, move]).data as { ok: boolean }).ok).toBe(false);
    expect((full.data as { ok: boolean }).ok).toBe(true);
  });

  it('refuses every history edit that removes or alters an approval without the reviewer', () => {
    const { doc, id } = boxDocument();
    const approved = approve(doc, id);
    const step = approved.featureHistory.find((entry) => entry.name === 'set_object_status') as { id: string };
    expectRefusal(approved, 'delete_step', { stepId: step.id }, 'S3P_OBJECT_LOCKED');
    expectRefusal(approved, 'set_step_suppressed', { stepId: step.id, suppressed: true }, 'S3P_OBJECT_LOCKED');
    expectRefusal(
      approved,
      'edit_step_params',
      { stepId: step.id, params: { objectIds: [id], state: 'in_review', role: 'designer', reason: 'x' } },
      'S3P_OBJECT_LOCKED',
    );
  });

  it('refuses reordering the approval step and keeps a replay that reproduces the same status', () => {
    const { doc, id, other } = boxDocument();
    const approved = approve(doc, id);
    const moved = apply(approved, 'move_entities', { ids: [other], delta: [1, 0, 0] });
    const approval = moved.featureHistory.find((entry) => entry.name === 'set_object_status') as { id: string };
    const result = execute(moved, 'reorder_step', { stepId: approval.id, newIndex: 0 });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('S3P_OBJECT_LOCKED');
    expect(result.document).toBe(moved);
    expect(ok(moved, 'replay_history', {}).rejected).toBeUndefined();
  });

  it('is cheap with many locked objects and runs: a command that changes records is judged within the budget', () => {
    const scene = routedPumpToVessel();
    const many: Record<string, unknown> = {};
    for (let index = 0; index < 2000; index += 1) many[`ghost-${index}`] = LOCKED_STATUS;
    const crowded = withCoordination(scene.doc, { version: 1, status: many as never });
    const pump = Object.keys(crowded.building?.elements ?? {})[0] as string;
    const next = apply(crowded, 'move_building_element', { elementIds: [pump], delta: [0, -100] });
    const started = performance.now();
    for (let index = 0; index < 20; index += 1) expect(objectLockGuard.check(crowded, next, 'x')).toBeNull();
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(1500));
  });

  it('insert_step cannot smuggle an edit of a locked object: a step that never reopens it is refused', () => {
    const { doc, id } = boxDocument();
    const review = apply(doc, 'set_object_status', status([id], 'in_review', 'designer'));
    const actions = [
      { command: 'move_entities', params: { ids: [id], delta: [1, 0, 0] } },
      { command: 'set_object_status', params: status([id], 'rejected', 'designer') },
    ];
    expectRefusal(review, 'insert_step', { name: 'build_project', params: { actions, onError: 'abort' } }, 'S3P_OBJECT_LOCKED');
    const reopening = [{ command: 'set_object_status', params: status([id], 'working', 'designer') }, ...actions];
    const allowed = execute(review, 'insert_step', { name: 'build_project', params: { actions: reopening, onError: 'abort' } });
    expect(allowed.rejected).toBeUndefined();
  });
});

const LOCKED_STATUS = { state: 'approved', reason: 'r', byRole: 'reviewer', step: 1 };
