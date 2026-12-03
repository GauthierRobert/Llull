/** Coordination on containment and duct runs: set_object_status / set_discipline_owner accept run ids, and the lock / ownership guards judge run edits. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getCoordination, ownerOf, ownershipOf, statusOf } from '@aec/systems/coordination/model';
import { objectExists, resolveObject } from '@aec/systems/coordination/resolve';
import { getElectrical } from '@aec/systems/electrical/model';
import { getHvac } from '@aec/systems/hvac/model';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { withSpec, LADDER_SPEC } from '../electrical/fixtures';
import { mainDoc } from '../hvac/fixtures';

const status = (objectIds: string[], state: string, role = 'reviewer'): unknown => ({ objectIds, state, role, reason: 'design review' });
const owner = (objectIds: string[], discipline: string): unknown => ({ objectIds, discipline });

const containmentRunId = (doc: CadDocument): string => getElectrical(doc).runOrder[0] as string;
const ductRunId = (doc: CadDocument): string => getHvac(doc).runOrder[0] as string;

const damper = (runId: string): unknown => ({ runId, at: { leg: 0, distance: 2000 }, type: 'volume_damper', lossCoefficient: 0.3 });
const terminal = (runId: string): unknown => ({ runId, at: { leg: 2, distance: 3000 }, type: 'diffuser', designFlowM3s: 0.5 });

const ladder = (specId: string, z: number): unknown => ({
  specId,
  type: 'ladder',
  widthMm: 300,
  segregation: 'lv_power',
  from: { point: [0, 5000, z], direction: [1, 0, 0] },
  legs: [{ direction: '+X', length: 8000 }],
});

/** A ladder run and the 12 m supply duct main from AHU-101 in one document. */
function plantRuns(): { doc: CadDocument; tray: string; duct: string } {
  const doc = apply(withSpec(mainDoc()), 'route_containment', ladder('LADDER-300', 6000));
  return { doc, tray: containmentRunId(doc), duct: ductRunId(doc) };
}

describe('coordination objects: containment and duct runs', () => {
  it('resolves a containment run id and a duct run id to themselves, and reports a deleted run as gone', () => {
    const { doc, tray, duct } = plantRuns();
    expect(tray).toMatch(/^crun-/);
    expect(duct).toMatch(/^duct-/);
    expect(resolveObject(doc, tray)).toEqual({ ok: true, id: tray });
    expect(resolveObject(doc, duct)).toEqual({ ok: true, id: duct });
    expect(objectExists(doc, tray)).toBe(true);
    expect(objectExists(apply(doc, 'delete_containment_run', { runId: tray }), tray)).toBe(false);
    const unknown = resolveObject(doc, 'crun-999.1');
    expect(unknown.ok).toBe(false);
    expect(unknown.ok ? '' : unknown.message).toContain('containment run or duct run');
  });

  it('set_object_status and set_discipline_owner accept run ids', () => {
    const { doc, tray, duct } = plantRuns();
    const reviewed = ok(doc, 'set_object_status', status([tray, duct], 'in_review', 'designer'));
    expect(reviewed.affected).toEqual([tray, duct]);
    expect(statusOf(getCoordination(reviewed.document), duct)?.state).toBe('in_review');
    const owned = ok(reviewed.document, 'set_discipline_owner', owner([tray], 'electrical'));
    expect(owned.affected).toEqual([tray]);
    expect(ownerOf(ownershipOf(getCoordination(owned.document)), tray)).toBe('electrical');
  });

  it('refuses deleting a locked containment run (S3P_OBJECT_LOCKED) and allows it once working again', () => {
    const { doc, tray } = plantRuns();
    const locked = apply(doc, 'set_object_status', status([tray], 'approved'));
    const refused = expectRefusal(locked, 'delete_containment_run', { runId: tray }, 'S3P_OBJECT_LOCKED');
    expect(refused.error?.ids).toEqual([tray]);
    const reopened = apply(locked, 'set_object_status', status([tray], 'working'));
    expect(getElectrical(apply(reopened, 'delete_containment_run', { runId: tray })).runs[tray]).toBeUndefined();
  });

  it('refuses a new inline component or air terminal on a locked duct run, and leaves the other run free', () => {
    const { doc, tray, duct } = plantRuns();
    const locked = apply(doc, 'set_object_status', status([duct], 'in_review', 'designer'));
    expectRefusal(locked, 'insert_duct_component', damper(duct), 'S3P_OBJECT_LOCKED');
    expectRefusal(locked, 'add_air_terminal', terminal(duct), 'S3P_OBJECT_LOCKED');
    expect(getElectrical(apply(locked, 'delete_containment_run', { runId: tray })).runOrder).toEqual([]);
  });

  it('refuses removing a component of a locked duct run (the run watches its components)', () => {
    const { doc, duct } = plantRuns();
    const withDamper = apply(doc, 'insert_duct_component', damper(duct));
    expect(getHvac(withDamper).componentOrder).toHaveLength(1);
    const locked = apply(withDamper, 'set_object_status', status([duct], 'approved'));
    expectRefusal(locked, 'delete_step', { stepId: withDamper.featureHistory.at(-1)?.id }, 'S3P_OBJECT_LOCKED');
  });

  it('refuses an edit of a run owned by another discipline while a discipline is active (S3P_DISCIPLINE_OWNED); a forceReason lifts it', () => {
    const { doc, tray, duct } = plantRuns();
    let owned = apply(doc, 'set_discipline_owner', owner([tray], 'electrical'));
    owned = apply(owned, 'set_discipline_owner', owner([duct], 'hvac'));
    const asPiping = apply(owned, 'set_active_discipline', { discipline: 'piping' });
    expectRefusal(asPiping, 'delete_containment_run', { runId: tray }, 'S3P_DISCIPLINE_OWNED');
    expectRefusal(asPiping, 'insert_duct_component', damper(duct), 'S3P_DISCIPLINE_OWNED');
    const asHvac = apply(owned, 'set_active_discipline', { discipline: 'hvac' });
    expect(getHvac(apply(asHvac, 'insert_duct_component', damper(duct))).componentOrder).toHaveLength(1);
    expectRefusal(asHvac, 'delete_containment_run', { runId: tray }, 'S3P_DISCIPLINE_OWNED');
    const forced = apply(owned, 'set_active_discipline', { discipline: 'piping', forceReason: 'reroute agreed in the clash meeting' });
    expect(getElectrical(apply(forced, 'delete_containment_run', { runId: tray })).runs[tray]).toBeUndefined();
  });

  it('a new run of an unrelated spec does not trip the lock of an existing run', () => {
    const { doc, tray } = plantRuns();
    const locked = apply(withSpec(doc, { ...LADDER_SPEC, id: 'LADDER-B' }), 'set_object_status', status([tray], 'approved'));
    const added = execute(locked, 'route_containment', ladder('LADDER-B', 7000));
    expect(added.rejected, added.summary).not.toBe(true);
    expect(getElectrical(added.document).runOrder).toHaveLength(2);
  });
});
