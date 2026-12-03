/** Discipline ownership (S3P-M11, FR-S3P-31): set_discipline_owner, set_active_discipline and the ownership guard. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { disciplineGuard } from '@aec/systems/coordination/disciplineGuard';
import { getCoordination, ownerOf, ownershipOf } from '@aec/systems/coordination/model';
import { coordinationErrors } from '@aec/systems/coordination/validate';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { add } from '../../../helpers/addEntity';
import { routedPumpToVessel } from '../../plant/piping/rteFixtures';

function boxes(): { doc: CadDocument; pipe: string; steel: string } {
  const first = add(createEmptyDocument(), 'add_box', { size: [10, 10, 10] });
  const second = add(first.doc, 'add_box', { size: [5, 5, 5], position: [50, 0, 0] });
  return { doc: second.doc, pipe: first.id, steel: second.id };
}

const owner = (objectIds: string[], discipline: string): unknown => ({ objectIds, discipline });

describe('set_discipline_owner', () => {
  it('records the owner per canonical object id and reports the change', () => {
    const { doc, pipe, steel } = boxes();
    const result = ok(doc, 'set_discipline_owner', owner([pipe, steel], 'piping'));
    expect(result.affected).toEqual([pipe, steel]);
    expect(result.data).toEqual({
      owners: [
        { objectId: pipe, from: null, to: 'piping' },
        { objectId: steel, from: null, to: 'piping' },
      ],
    });
    expect(ownerOf(ownershipOf(getCoordination(result.document)), pipe)).toBe('piping');
    expect(result.document.featureHistory.at(-1)?.name).toBe('set_discipline_owner');
  });

  it('is pure: the input is untouched and the same call twice gives the same document', () => {
    const { doc, pipe } = boxes();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'set_discipline_owner', owner([pipe], 'structure'));
    expect(JSON.stringify(doc)).toBe(before);
    expect(execute(doc, 'set_discipline_owner', owner([pipe], 'structure')).document).toEqual(first.document);
  });

  it('releases an object with "none" and answers a repeat as an unchanged no-op with affected []', () => {
    const { doc, pipe } = boxes();
    const owned = apply(doc, 'set_discipline_owner', owner([pipe], 'hvac'));
    const again = ok(owned, 'set_discipline_owner', owner([pipe], 'hvac'));
    expect(again.affected).toEqual([]);
    expect(again.document).toBe(owned);
    const released = ok(owned, 'set_discipline_owner', owner([pipe], 'none'));
    expect(released.affected).toEqual([pipe]);
    expect(ownershipOf(getCoordination(released.document)).owners).toEqual({});
    expect(ok(doc, 'set_discipline_owner', owner([pipe], 'none')).affected).toEqual([]);
  });

  it('refuses unknown, reserved and invalid input with the document unchanged, and is all-or-nothing', () => {
    const { doc, pipe } = boxes();
    expectRefusal(doc, 'set_discipline_owner', owner(['nothing'], 'piping'), 'S3P_OBJECT_UNKNOWN', 'objectIds');
    expectRefusal(doc, 'set_discipline_owner', owner([pipe, 'nothing'], 'piping'), 'S3P_OBJECT_UNKNOWN');
    expectRefusal(doc, 'set_discipline_owner', owner(['constructor'], 'piping'), 'CMD_RESERVED_ID');
    expectRefusal(doc, 'set_discipline_owner', owner([pipe], 'plumbing'), 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'set_discipline_owner', owner([], 'piping'), 'CMD_INVALID_PARAMS');
  });

  it('refuses handing over an object of another discipline while it is not forced, and allows it when forced', () => {
    const { doc, pipe } = boxes();
    const owned = apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'set_active_discipline', { discipline: 'structure' });
    const refused = expectRefusal(owned, 'set_discipline_owner', owner([pipe], 'structure'), 'S3P_DISCIPLINE_OWNED', 'objectIds');
    expect(refused.error?.ids).toEqual([pipe]);
    const forced = apply(owned, 'set_active_discipline', { discipline: 'structure', forceReason: 'hand-over agreed in review' });
    expect(ok(forced, 'set_discipline_owner', owner([pipe], 'structure')).affected).toEqual([pipe]);
  });
});

describe('set_active_discipline', () => {
  it('sets, forces with a reason, drops the force on the next call and clears with none', () => {
    const { doc } = boxes();
    const active = ok(doc, 'set_active_discipline', { discipline: 'piping' });
    expect(active.affected).toEqual([]);
    expect(active.data).toEqual({ active: 'piping', forced: false, forceReason: null });
    const forced = ok(active.document, 'set_active_discipline', { discipline: 'piping', forceReason: '  clash fix  ' });
    expect(forced.data).toEqual({ active: 'piping', forced: true, forceReason: 'clash fix' });
    expect(ownershipOf(getCoordination(forced.document)).forceReason).toBe('clash fix');
    const plain = apply(forced.document, 'set_active_discipline', { discipline: 'piping' });
    expect(ownershipOf(getCoordination(plain)).forceReason).toBeUndefined();
    const cleared = apply(plain, 'set_active_discipline', { discipline: 'none' });
    expect(ownershipOf(getCoordination(cleared)).active).toBeUndefined();
  });

  it('is pure and a repeat is an unchanged no-op', () => {
    const { doc } = boxes();
    const before = JSON.stringify(doc);
    const first = execute(doc, 'set_active_discipline', { discipline: 'hvac' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(execute(first.document, 'set_active_discipline', { discipline: 'hvac' }).document).toBe(first.document);
    expect(execute(doc, 'set_active_discipline', { discipline: 'none' }).document).toBe(doc);
  });

  it('refuses a blank reason and a reason without a discipline', () => {
    const { doc } = boxes();
    expectRefusal(doc, 'set_active_discipline', { discipline: 'piping', forceReason: '   ' }, 'S3P_DISCIPLINE_INVALID', 'forceReason');
    expectRefusal(doc, 'set_active_discipline', { discipline: 'none', forceReason: 'why' }, 'S3P_DISCIPLINE_INVALID', 'forceReason');
    expectRefusal(doc, 'set_active_discipline', { discipline: 'plumbing' }, 'CMD_INVALID_PARAMS');
    expectRefusal(doc, 'set_active_discipline', { discipline: 'piping', forceReason: 'x'.repeat(513) }, 'CMD_INVALID_PARAMS');
  });
});

describe('the discipline guard', () => {
  it('refuses a command that edits an object owned by another discipline and allows own, unowned and forced edits', () => {
    const { doc, pipe, steel } = boxes();
    const armed = apply(
      apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'set_discipline_owner', owner([steel], 'structure')),
      'set_active_discipline',
      { discipline: 'structure' },
    );
    const refused = expectRefusal(armed, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }, 'S3P_DISCIPLINE_OWNED');
    expect(refused.error?.ids).toEqual([pipe]);
    expect(refused.summary).toContain('piping');
    expectRefusal(armed, 'delete_entities', { ids: [pipe] }, 'S3P_DISCIPLINE_OWNED');
    expect(ok(armed, 'move_entities', { ids: [steel], delta: [1, 0, 0] }).rejected).toBeUndefined();
    const third = add(armed, 'add_box', { size: [1, 1, 1], position: [0, 90, 0] });
    expect(ok(third.doc, 'move_entities', { ids: [third.id], delta: [1, 0, 0] }).rejected).toBeUndefined();
    const forced = apply(armed, 'set_active_discipline', { discipline: 'structure', forceReason: 'coordination fix' });
    expect(ok(forced, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }).rejected).toBeUndefined();
  });

  it('judges nothing while no discipline is active, after "none", and for the owner switching discipline', () => {
    const { doc, pipe } = boxes();
    const owned = apply(doc, 'set_discipline_owner', owner([pipe], 'piping'));
    expect(ok(owned, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }).rejected).toBeUndefined();
    const armed = apply(owned, 'set_active_discipline', { discipline: 'hvac' });
    expectRefusal(armed, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }, 'S3P_DISCIPLINE_OWNED');
    const piping = apply(armed, 'set_active_discipline', { discipline: 'piping' });
    expect(ok(piping, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }).rejected).toBeUndefined();
    const off = apply(armed, 'set_active_discipline', { discipline: 'none' });
    expect(ok(off, 'move_entities', { ids: [pipe], delta: [1, 0, 0] }).rejected).toBeUndefined();
  });

  it('exempts replay and whole-document replacements, and a command that touches nothing owned', () => {
    const { doc, pipe, steel } = boxes();
    const armed = apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'set_active_discipline', { discipline: 'structure' });
    expect(disciplineGuard.check(armed, doc, 'move_entities', { replaying: true })).toBeNull();
    expect(disciplineGuard.check(armed, doc, 'load_document')).toBeNull();
    expect(disciplineGuard.check(armed, armed, 'move_entities')).toBeNull();
    expect(ok(armed, 'move_entities', { ids: [steel], delta: [1, 0, 0] }).affected).toEqual([steel]);
  });

  it('judges the inner steps of a build_project one by one: a composite that switches discipline, edits and switches back passes like the same calls made separately', () => {
    const { doc, pipe } = boxes();
    const armed = apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'set_active_discipline', { discipline: 'structure' });
    const composite = execute(armed, 'build_project', {
      actions: [
        { command: 'set_active_discipline', params: { discipline: 'piping' } },
        { command: 'move_entities', params: { ids: [pipe], delta: [1, 0, 0] } },
        { command: 'set_active_discipline', params: { discipline: 'structure' } },
      ],
    });
    expect(composite.rejected).toBeUndefined();
    expect(composite.document.entities[pipe]).not.toEqual(armed.entities[pipe]);
    const refused = execute(armed, 'build_project', { actions: [{ command: 'move_entities', params: { ids: [pipe], delta: [1, 0, 0] } }] });
    expect(JSON.stringify(refused.document.entities[pipe])).toBe(JSON.stringify(armed.entities[pipe]));
    expect(refused.summary).toContain('S3P_DISCIPLINE_OWNED');
  });

  it('judges a derived consequence: the pump an equipment owner moves re-routes a piping-owned line', () => {
    const scene = routedPumpToVessel();
    const armed = apply(apply(scene.doc, 'set_discipline_owner', owner([scene.line], 'piping')), 'set_active_discipline', {
      discipline: 'equipment',
    });
    const refused = expectRefusal(
      armed,
      'update_equipment_parameters',
      { equipment: 'V-101', set: { location: [7500, 3000] } },
      'S3P_DISCIPLINE_OWNED',
    );
    expect(refused.error?.ids).toEqual([scene.line]);
  });
});

describe('ownership in the document', () => {
  it('survives save and load, rejects a malformed record on load and reports the owner of a deleted object', () => {
    const { doc, pipe } = boxes();
    const armed = apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'set_active_discipline', { discipline: 'hvac' });
    const loaded = deserializeDocument(serializeDocument(armed));
    expect(ownershipOf(getCoordination(loaded))).toEqual({ active: 'hvac', owners: { [pipe]: 'piping' } });
    expect(coordinationErrors({ version: 1, status: {}, ownership: { owners: { a: 'plumbing' } } })).not.toEqual([]);
    expect(coordinationErrors({ version: 1, status: {}, ownership: { forceReason: 'x', owners: {} } })).not.toEqual([]);
    expect(coordinationErrors({ version: 1, status: {}, ownership: { active: 'piping', forceReason: '  ', owners: {} } })).not.toEqual([]);
    expect(coordinationErrors({ version: 1, status: {}, ownership: { owners: { constructor: 'piping' } } })).not.toEqual([]);
    expect(
      coordinationErrors({ version: 1, status: {}, ownership: { active: 'piping', forceReason: 'x'.repeat(513), owners: {} } }),
    ).not.toEqual([]);
    const gone = apply(apply(doc, 'set_discipline_owner', owner([pipe], 'piping')), 'delete_entities', { ids: [pipe] });
    const check = ok(gone, 'check_integrity', {});
    const found = (check.data as { findings: Array<{ code: string; action?: string; objectIds: string[] }> }).findings;
    expect(found).toEqual([expect.objectContaining({ code: 'INT_DANGLING_HOST', objectIds: [pipe], action: 'remove_owner' })]);
    const repaired = ok(gone, 'repair_integrity', { actions: ['remove_owner'], apply: true });
    expect(ownershipOf(getCoordination(repaired.document)).owners).toEqual({});
  });
});
