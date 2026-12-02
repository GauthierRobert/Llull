/** Review regressions of SVC-M4: the exemption never hides real clashes, frozen provisions stay put, every fix command clears its finding, openings are found by their outline. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { mainDoc } from '../hvac/fixtures';
import { pipeThroughSlab } from './fixtures';

const clashes = (doc: CadDocument): string[] =>
  (data<{ clashes: Array<{ a: string; b: string; kind: string }> }>(doc, 'check_clashes', {}).clashes ?? []).map(
    (clash) => `${clash.a}|${clash.b}|${clash.kind}`,
  );
const findings = (doc: CadDocument): string[] =>
  data<{ findings: Array<{ code: string }> }>(doc, 'check_penetrations', {})
    .findings.map((finding) => finding.code)
    .sort();

function ductThroughWall(): { doc: CadDocument; wallId: string } {
  const doc = apply(mainDoc({ diameterMm: 400 }), 'draw_walls', {
    points: [
      [3500, -2000],
      [3500, 2000],
    ],
    thickness: 200,
    height: 3000,
  });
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
    const second = apply(approved, 'draw_walls', {
      points: [
        [3600, -2000],
        [3600, 2000],
      ],
      thickness: 200,
      height: 3000,
    });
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
    expect(
      findings(apply(requested, 'assign_firestop', { provisionIds: getPenetrations(requested).order, product: 'P', ratingMin: 90 })),
    ).toEqual([]);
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
    const withOther = apply(cut, 'add_slab_opening', {
      slabId,
      boundary: [
        [600, 600],
        [800, 600],
        [800, 800],
        [600, 800],
      ],
    });
    const otherDeleted = apply(withOther, 'delete_slab_opening', { slabId, index: 1 });
    expect(getPenetrations(otherDeleted).provisions[id]?.realized?.kind).toBe('slab_opening');
    const reordered = apply(withOther, 'delete_slab_opening', { slabId, index: 0 });
    const released = getPenetrations(reordered).provisions[id];
    expect(released?.realized).toBeUndefined();
    expect(data<{ crossings: Array<{ status: string }> }>(reordered, 'find_penetrations', {}).crossings[0]?.status).toBe('provided');
  });
});

describe('gratings, members and sleeve bodies', () => {
  it('finds a pipe through a grating panel (host kind grating) and cuts the panel opening (host kind grating)', async () => {
    const { gratedFrame } = await import('../../plant/structures/accessFixtures');
    const { doc: frame, ids: panels } = gratedFrame();
    const grating = frame.building?.elements[panels[0] as string];
    if (grating?.category !== 'grating') throw new Error('no grating');
    const level = frame.building?.levels[grating.levelId];
    const [cx, cy] = [
      grating.boundary.reduce((sum, point) => sum + point[0], 0) / grating.boundary.length,
      grating.boundary.reduce((sum, point) => sum + point[1], 0) / grating.boundary.length,
    ];
    const top = (level?.elevation ?? 0) + grating.topOffset;
    const doc = apply(frame, 'add_pipe_run', {
      points: [
        [cx, cy, top - 500],
        [cx, cy, top + 500],
      ],
      dn: 50,
    });
    const found = data<{ crossings: Array<{ hostKind: string; status: string }> }>(doc, 'find_penetrations', { hostKinds: ['grating'] });
    expect(found.crossings).toHaveLength(1);
    const requested = apply(doc, 'request_provision', { host: grating.id });
    const ids = getPenetrations(requested).order;
    const cut = ok(
      apply(requested, 'set_provision_status', { provisionIds: ids, status: 'approved' }),
      'create_openings_from_provisions',
      {},
    ).document;
    expect(getPenetrations(cut).provisions[ids[0] as string]?.realized?.kind).toBe('grating_opening');
  });

  it('derives a read-only hollow sleeve body for an approved sleeve, follows the service until cut, is guarded and re-derived on load', async () => {
    const { doc, pipeId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', { type: 'sleeve' });
    const id = getPenetrations(requested).order[0] as string;
    expect(requested.entities[`${id}/sleeve`]).toBeUndefined();
    const approved = apply(requested, 'set_provision_status', { provisionIds: [id], status: 'approved' });
    const body = approved.entities[`${id}/sleeve`];
    expect(body?.kind).toBe('mesh');
    const moved = apply(approved, 'move_building_element', { elementIds: [pipeId], delta: [200, 0] });
    expect(JSON.stringify(moved.entities[`${id}/sleeve`])).not.toBe(JSON.stringify(body));
    expect(execute(approved, 'delete_entities', { ids: [`${id}/sleeve`] }).rejected).toBe(true);
    expect(apply(approved, 'remove_provision', { provisionIds: [id] }).entities[`${id}/sleeve`]).toBeUndefined();
    const { serializeDocument, deserializeDocument } = await import('@core/commands/persistence/serialization');
    const saved = serializeDocument(approved);
    expect(saved).not.toMatch(/"[^"]*\/sleeve":\{/);
    expect(deserializeDocument(saved).entities[`${id}/sleeve`]).toBeDefined();
    const opening = apply(apply(doc, 'request_provision', { type: 'opening' }), 'set_provision_status', {
      provisionIds: getPenetrations(apply(doc, 'request_provision', { type: 'opening' })).order,
      status: 'approved',
    });
    expect(Object.keys(opening.entities).some((key) => key.endsWith('/sleeve'))).toBe(false);
  });

  it('sleeves of a rectangular service are rectangular tubes (tray through a wall)', async () => {
    const { trayDoc } = await import('../electrical/fixtures');
    const doc = apply(trayDoc(), 'draw_walls', {
      points: [
        [10000, -2000],
        [10000, 2000],
      ],
      thickness: 200,
      height: 6000,
    });
    const requested = apply(doc, 'request_provision', { type: 'sleeve' });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    expect(Object.keys(approved.entities).filter((key) => key.endsWith('/sleeve'))).toHaveLength(1);
  });
});

describe('the penetration spool on a pipe run (S3P-PIP-22)', () => {
  it('an approved sleeve is a non-pressure part of its run at the crossing, in the takeoff, re-derived from the provision and absent from the PCF', async () => {
    const { insulatedLineThroughSlab } = await import('./fixtures');
    const { deriveRun } = await import('@aec/plant/piping/routeParts');
    const { doc, runId } = insulatedLineThroughSlab(30);
    const run = doc.plant?.piping?.runs[runId];
    const plain = deriveRun(doc, run as NonNullable<typeof run>);
    if (!plain.ok) throw new Error('run does not derive');
    const requested = apply(doc, 'request_provision', { type: 'sleeve', clearanceMm: 25 });
    expect(deriveRun(requested, run as NonNullable<typeof run>)).toMatchObject({ ok: true, parts: plain.parts });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    const derived = deriveRun(approved, run as NonNullable<typeof run>);
    if (!derived.ok) throw new Error('run does not derive');
    const sleeve = derived.parts.find((part) => part.kind === 'sleeve');
    expect(sleeve).toMatchObject({ id: `${runId}/sleeve-1`, typeKey: 'penetrationSleeve', ports: [] });
    expect(sleeve?.dims['innerSizeMm']).toBeCloseTo(224.3, 6);
    expect(sleeve?.dims['length']).toBeCloseTo(200, 3);
    expect(derived.parts.filter((part) => part.kind !== 'sleeve')).toEqual(plain.parts);
    const takeoff = JSON.stringify(data(approved, 'piping_takeoff', {}));
    expect(takeoff).toContain('penetrationSleeve');
    expect(JSON.stringify(data(requested, 'piping_takeoff', {}))).not.toContain('penetrationSleeve');
    const pcf = JSON.stringify(data(approved, 'export_pcf', { lineIds: [run?.lineId] }));
    expect(pcf).toContain('penetration sleeve');
    const removed = apply(approved, 'remove_provision', { provisionIds: getPenetrations(approved).order });
    const after = deriveRun(removed, run as NonNullable<typeof run>);
    expect(after.ok && after.parts.some((part) => part.kind === 'sleeve')).toBe(false);
  });
});
