/** Review regressions of SVC-M4: the exemption never hides real clashes, frozen provisions stay put, every fix command clears its finding, openings are found by their outline. */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { mainDoc } from '../hvac/fixtures';
import { pipeThroughSlab } from './fixtures';

const clashes = (doc: CadDocument): string[] =>
  (data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(doc, 'check_clashes', {}).clashes ?? []).map((clash) => `${clash.a}|${clash.b}|${clash.kind}`);
const findings = (doc: CadDocument): string[] =>
  data<{ findings: Array<{ code: string }> }>(doc, 'check_penetrations', {}).findings.map((finding) => finding.code).sort();

function ductThroughWall(): { doc: CadDocument; wallId: string } {
  const doc = apply(mainDoc({ diameterMm: 400 }), 'draw_walls', { points: [[3500, -2000], [3500, 2000]], thickness: 200, height: 3000 });
  return { doc, wallId: doc.building?.elementOrder.at(-1) as string };
}

describe('clash exemption', () => {
  it('a built provision does not follow a wall moved 1500 mm: the clash count equals the one without any provision', () => {
    const { doc, wallId } = ductThroughWall();
    const requested = apply(doc, 'request_provision', {});
    const ids = getPenetrations(requested).order;
    const approved = apply(requested, 'set_provision_status', { provisionIds: ids, status: 'approved' });
    const built = apply(approved, 'set_provision_status', { provisionIds: ids, status: 'built' });
    const before = getPenetrations(built).provisions[ids[0] as string]?.point;
    const moved = ok(built, 'move_building_element', { elementIds: [wallId], delta: [1500, 0] }).document;
    expect(getPenetrations(moved).provisions[ids[0] as string]?.point).toEqual(before);
    const bare = apply(doc, 'move_building_element', { elementIds: [wallId], delta: [1500, 0] });
    expect(clashes(moved)).toEqual(clashes(bare));
    expect(clashes(moved).length).toBeGreaterThan(0);
    expect(findings(moved)).toContain('SVC_PROVISION_STALE');
  });

  it('a real wall opening moves with its wall and only its own crossing stays exempt: the elbow clash remains', () => {
    const { doc, wallId } = ductThroughWall();
    const ids = getPenetrations(apply(doc, 'request_provision', {})).order;
    const approved = apply(apply(doc, 'request_provision', {}), 'set_provision_status', { provisionIds: ids, status: 'approved' });
    const cut = ok(approved, 'create_openings_from_provisions', {}).document;
    const moved = apply(cut, 'move_building_element', { elementIds: [wallId], delta: [1500, 0] });
    const bare = clashes(apply(doc, 'move_building_element', { elementIds: [wallId], delta: [1500, 0] }));
    expect(clashes(moved).length).toBeGreaterThan(0);
    expect(clashes(moved).length).toBeLessThan(bare.length);
    expect(clashes(moved).every((clash) => bare.includes(clash))).toBe(true);
  });

  it('exempts per clash body: a service crossing the host a second time keeps that clash', () => {
    const { doc } = ductThroughWall();
    const approved = apply(apply(doc, 'request_provision', {}), 'set_provision_status', {
      provisionIds: getPenetrations(apply(doc, 'request_provision', {})).order,
      status: 'approved',
    });
    expect(clashes(approved)).toEqual([]);
    const second = apply(approved, 'draw_walls', { points: [[3600, -2000], [3600, 2000]], thickness: 200, height: 3000 });
    expect(clashes(second).length).toBeGreaterThan(0);
  });
});

describe('fix commands clear their findings', () => {
  it('an orphan provision (service moved away) is cleared by remove_provision; a rejected orphan is not reported', () => {
    const { doc, pipeId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const id = getPenetrations(requested).order[0] as string;
    const away = apply(requested, 'move_building_element', { elementIds: [pipeId], delta: [5000, 0] });
    const [orphan] = data<{ findings: Array<{ code: string; fixCommand: string }> }>(away, 'check_penetrations', {}).findings;
    expect(orphan).toMatchObject({ code: 'SVC_PROVISION_ORPHAN', fixCommand: 'remove_provision' });
    expect(findings(apply(away, 'remove_provision', { provisionIds: [id] }))).toEqual([]);
    const rejected = apply(away, 'set_provision_status', { provisionIds: [id], status: 'rejected' });
    expect(findings(rejected)).toEqual([]);
    expectRefusal(away, 'remove_provision', { provisionIds: ['nope'] }, 'PEN_PROVISION_UNKNOWN', 'provisionIds');
    expectRefusal(apply(away, 'set_units', { units: 'm' }), 'remove_provision', { provisionIds: [id] }, 'PEN_UNITS_UNSUPPORTED');
  });

  it('request_provision clears an unopened crossing and assign_firestop a rating finding', () => {
    const { doc } = pipeThroughSlab();
    expect(findings(doc)).toEqual(['SVC_UNOPENED_CROSSING']);
    const requested = apply(doc, 'request_provision', { requiredRatingMin: 90 });
    expect(findings(requested)).toEqual(['SVC_FIRESTOP_RATING']);
    expect(findings(apply(requested, 'assign_firestop', { provisionIds: getPenetrations(requested).order, product: 'P', ratingMin: 90 }))).toEqual([]);
  });
});

describe('realization is keyed by the cut outline, not an index', () => {
  it('deleting another slab opening by hand does not break the realization, deleting its own releases the provision', () => {
    const { doc, slabId } = pipeThroughSlab();
    const approved = apply(apply(doc, 'request_provision', {}), 'set_provision_status', {
      provisionIds: getPenetrations(apply(doc, 'request_provision', {})).order,
      status: 'approved',
    });
    const cut = ok(approved, 'create_openings_from_provisions', {}).document;
    const id = getPenetrations(cut).order[0] as string;
    const withOther = apply(cut, 'add_slab_opening', { slabId, boundary: [[600, 600], [800, 600], [800, 800], [600, 800]] });
    const otherDeleted = apply(withOther, 'delete_slab_opening', { slabId, index: 1 });
    expect(getPenetrations(otherDeleted).provisions[id]?.realized?.kind).toBe('slab_opening');
    const reordered = apply(withOther, 'delete_slab_opening', { slabId, index: 0 });
    const released = getPenetrations(reordered).provisions[id];
    expect(released?.realized).toBeUndefined();
    expect(data<{ crossings: Array<{ status: string }> }>(reordered, 'find_penetrations', {}).crossings[0]?.status).toBe('provided');
  });
});
