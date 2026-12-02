/** find_penetrations / request_provision / set_provision_status / create_openings_from_provisions / assign_firestop / check_penetrations (SVC-M4, FR-S3P-18, VC-S3P-18, 19). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { penetrationsErrors } from '@aec/systems/penetrations/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { insulatedLineThroughSlab, pipeThroughSlab, slabDocument } from './fixtures';

interface Row {
  key: string;
  sourceId: string;
  hostId: string;
  hostKind: string;
  status: string;
  shape: string;
  bareSizeMm: number[];
  outerSizeMm: number[];
  insulationMm: number;
  thicknessMm: number;
  provisionId: string | null;
  code?: string;
}
interface Found {
  crossings: Row[];
  provisions: Array<{ id: string; status: string; innerDiameterMm?: number }>;
  orphans: string[];
  counts: { total: number; byStatus: Record<string, number>; byCode: Record<string, number>; byHost: Record<string, number> };
}
interface Check {
  findings: Array<{ code: string; severity: string; objectIds: string[]; fixCommand: string }>;
  counts: { total: number; byCode: Record<string, number> };
  clean: boolean;
}

describe('find_penetrations', () => {
  it('finds a pipe through a slab: one unopened crossing with the pipe OD and the slab thickness', () => {
    const { doc, pipeId, slabId } = pipeThroughSlab();
    const found = data<Found>(doc, 'find_penetrations', {});
    expect(found.counts).toMatchObject({ total: 1, byStatus: { unopened: 1 }, byCode: { SVC_UNOPENED_CROSSING: 1 }, byHost: { slab: 1 } });
    expect(found.crossings[0]).toMatchObject({
      sourceId: pipeId,
      hostId: slabId,
      hostKind: 'slab',
      status: 'unopened',
      shape: 'round',
      code: 'SVC_UNOPENED_CROSSING',
      insulationMm: 0,
    });
    expect(found.crossings[0]?.bareSizeMm[0]).toBeCloseTo(114.3, 3);
    expect(found.crossings[0]?.thicknessMm).toBeCloseTo(200, 3);
  });

  it('reports no crossing without a host or without a service, and has no byCode key then', () => {
    const slabOnly = data<Found>(slabDocument(), 'find_penetrations', {});
    expect(slabOnly.counts.total).toBe(0);
    expect(slabOnly.counts.byCode).toEqual({});
  });

  it('is insulation aware: the outer size of an insulated spec-driven line is OD + 2 x insulation', () => {
    const { doc } = insulatedLineThroughSlab(30);
    const found = data<Found>(doc, 'find_penetrations', {});
    expect(found.crossings).toHaveLength(1);
    expect(found.crossings[0]?.insulationMm).toBeCloseTo(30, 3);
    expect(found.crossings[0]?.outerSizeMm[0]).toBeCloseTo(174.3, 3);
    expect(found.crossings[0]?.bareSizeMm[0]).toBeCloseTo(114.3, 3);
  });

  it('filters by host kind, source and status and refuses a non-mm document', () => {
    const { doc, pipeId } = pipeThroughSlab();
    expect(data<Found>(doc, 'find_penetrations', { hostKinds: ['wall'] }).counts.total).toBe(0);
    expect(data<Found>(doc, 'find_penetrations', { sourceIds: [pipeId], statuses: ['unopened'] }).counts.total).toBe(1);
    expect(data<Found>(doc, 'find_penetrations', { sourceIds: ['nope'] }).counts.total).toBe(0);
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'find_penetrations', {}, 'PEN_UNITS_UNSUPPORTED');
  });

  it('finds a tray through a wall, a pipe through a steel member web and nothing for a service beside the host', () => {
    let doc = apply(
      apply(slabDocument(), 'draw_walls', {
        points: [
          [5000, -2000],
          [5000, 2000],
        ],
        thickness: 200,
        height: 3000,
      }),
      'add_cable_tray',
      {
        points: [
          [4000, 0, 1500],
          [6000, 0, 1500],
        ],
        width: 300,
        height: 60,
      },
    );
    let found = data<Found>(doc, 'find_penetrations', {});
    expect(found.crossings.map((crossing) => [crossing.hostKind, crossing.shape])).toEqual([['wall', 'rect']]);
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 3000, 1000], end: [6000, 3000, 1000] });
    doc = apply(doc, 'add_pipe_run', {
      points: [
        [1000, 3000, 500],
        [1000, 3000, 1500],
      ],
      dn: 50,
    });
    found = data<Found>(doc, 'find_penetrations', {});
    expect(found.counts.byHost).toEqual({ wall: 1, member: 1 });
    expect(data<Found>(doc, 'find_penetrations', { hostKinds: ['member'] }).crossings[0]?.hostKind).toBe('member');
  });
});

describe('request_provision', () => {
  it('requests a sleeve sized OD + 2 x insulation + 2 x clearance and links it to the crossing (VC-S3P-18)', () => {
    const { doc } = pipeThroughSlab();
    const result = ok(doc, 'request_provision', { type: 'sleeve', clearanceMm: 25 });
    const made = (result.data as { penetrations: Array<{ id: string; innerDiameterMm: number; status: string; type: string }> })
      .penetrations;
    expect(made).toHaveLength(1);
    expect(made[0]?.innerDiameterMm).toBeCloseTo(164.3, 6);
    expect(made[0]).toMatchObject({ status: 'requested', type: 'sleeve' });
    expect(result.affected).toEqual([made[0]?.id]);
    expect(getPenetrations(result.document).order).toEqual([made[0]?.id]);
    const after = data<Found>(result.document, 'find_penetrations', {});
    expect(after.crossings[0]).toMatchObject({ status: 'provided', provisionId: made[0]?.id });
    expect(after.counts.byCode).toEqual({});
  });

  it('adds the insulation: 114.3 + 2 x 30 + 2 x 25 = 224.3 for the insulated line', () => {
    const { doc } = insulatedLineThroughSlab(30);
    const made = data<{ penetrations: Array<{ innerDiameterMm: number }> }>(doc, 'request_provision', { clearanceMm: 25 }).penetrations;
    expect(made[0]?.innerDiameterMm).toBeCloseTo(224.3, 6);
  });

  it('is pure and skips crossings that already have a provision', () => {
    const { doc } = pipeThroughSlab();
    const before = JSON.stringify(doc);
    const next = apply(doc, 'request_provision', {});
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(next, 'request_provision', {}, 'PEN_NO_CROSSING');
  });

  it('selects by service, by host and by ordinal; refuses unknown ids, several services and a non-mm document', () => {
    const { doc, pipeId, slabId } = pipeThroughSlab();
    expect(ok(doc, 'request_provision', { crossing: { runId: pipeId }, host: slabId }).affected).toHaveLength(1);
    expectRefusal(doc, 'request_provision', { crossing: { runId: pipeId, ordinal: 3 } }, 'PEN_NO_CROSSING');
    expectRefusal(doc, 'request_provision', { crossing: { runId: 'nope' } }, 'PEN_SOURCE_UNKNOWN', 'crossing');
    expectRefusal(doc, 'request_provision', { crossing: { runId: pipeId, ductId: pipeId } }, 'PEN_SOURCE_UNKNOWN');
    expectRefusal(doc, 'request_provision', { host: 'nope' }, 'PEN_HOST_UNKNOWN', 'host');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'request_provision', {}, 'PEN_UNITS_UNSUPPORTED');
  });

  it('re-requests a rejected provision in place and the crossing is unopened while it is rejected', () => {
    const { doc } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const id = getPenetrations(requested).order[0] as string;
    const rejected = apply(requested, 'set_provision_status', { provisionIds: [id], status: 'rejected', note: 'no room' });
    expect(data<Found>(rejected, 'find_penetrations', {}).counts.byCode).toEqual({ SVC_UNOPENED_CROSSING: 1 });
    const again = apply(rejected, 'request_provision', { type: 'sleeve' });
    expect(getPenetrations(again).order).toEqual([id]);
    expect(getPenetrations(again).provisions[id]).toMatchObject({ type: 'sleeve', status: 'requested' });
  });
});

describe('provisions follow their crossing', () => {
  it('re-derives the snapshot when the pipe moves and reports an orphan when it leaves the slab', () => {
    const { doc, pipeId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const id = getPenetrations(requested).order[0] as string;
    const moved = execute(requested, 'move_building_element', { elementIds: [pipeId], delta: [300, 0] });
    expect(moved.rejected, moved.summary).toBeUndefined();
    expect(getPenetrations(moved.document).provisions[id]?.point[0]).toBeCloseTo(300, 3);
    expect(moved.summary).toContain('Re-derived 1 provision');
    expect(data<Found>(moved.document, 'find_penetrations', {}).crossings[0]?.status).toBe('provided');
    const away = apply(requested, 'move_building_element', { elementIds: [pipeId], delta: [5000, 0] });
    const check = data<Check>(away, 'check_penetrations', {});
    expect(check.findings.map((finding) => finding.code)).toEqual(['SVC_PROVISION_ORPHAN']);
    expect(data<Found>(away, 'find_penetrations', {}).orphans).toEqual([id]);
  });
});

describe('set_provision_status', () => {
  const requestedDoc = (): { doc: ReturnType<typeof slabDocument>; id: string } => {
    const doc = apply(pipeThroughSlab().doc, 'request_provision', {});
    return { doc, id: getPenetrations(doc).order[0] as string };
  };

  it('walks requested -> approved -> built and keeps the note', () => {
    const { doc, id } = requestedDoc();
    const approved = apply(doc, 'set_provision_status', { provisionIds: [id], status: 'approved', note: 'ok by structure' });
    expect(getPenetrations(approved).provisions[id]).toMatchObject({ status: 'approved', note: 'ok by structure' });
    expect(getPenetrations(apply(approved, 'set_provision_status', { provisionIds: [id], status: 'built' })).provisions[id]?.status).toBe(
      'built',
    );
  });

  it('refuses a disallowed transition, an unknown id and a non-mm document, applying nothing', () => {
    const { doc, id } = requestedDoc();
    expectRefusal(doc, 'set_provision_status', { provisionIds: [id], status: 'built' }, 'PEN_STATUS_TRANSITION', 'provisionIds');
    expectRefusal(doc, 'set_provision_status', { provisionIds: [id], status: 'requested' }, 'PEN_STATUS_TRANSITION');
    expectRefusal(doc, 'set_provision_status', { provisionIds: [id, 'nope'], status: 'approved' }, 'PEN_PROVISION_UNKNOWN');
    expectRefusal(
      apply(doc, 'set_units', { units: 'm' }),
      'set_provision_status',
      { provisionIds: [id], status: 'approved' },
      'PEN_UNITS_UNSUPPORTED',
    );
  });
});

describe('create_openings_from_provisions', () => {
  it('cuts an approved provision as a real slab opening that opens the crossing and clears check_penetrations', () => {
    const { doc, slabId } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', { clearanceMm: 25 });
    const id = getPenetrations(requested).order[0] as string;
    const approved = apply(requested, 'set_provision_status', { provisionIds: [id], status: 'approved' });
    const result = ok(approved, 'create_openings_from_provisions', {});
    const slab = result.document.building?.elements[slabId];
    expect(slab?.category === 'slab' ? slab.openings?.length : 0).toBe(1);
    expect(getPenetrations(result.document).provisions[id]?.realized).toMatchObject({ kind: 'slab_opening', hostId: slabId });
    expect(data<Found>(result.document, 'find_penetrations', {}).crossings[0]?.status).toBe('opened');
    expect(data<Check>(result.document, 'check_penetrations', {}).clean).toBe(true);
    expectRefusal(result.document, 'create_openings_from_provisions', {}, 'PEN_NOT_APPROVED');
  });

  it('cuts a wall opening (window-type, material void) for a wall provision, and refuses unapproved provisions', () => {
    let doc = apply(slabDocument(), 'draw_walls', {
      points: [
        [5000, -2000],
        [5000, 2000],
      ],
      thickness: 200,
      height: 3000,
    });
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [4000, 0, 1500],
        [6000, 0, 1500],
      ],
      width: 300,
      height: 60,
    });
    const requested = apply(doc, 'request_provision', { type: 'opening' });
    const id = getPenetrations(requested).order[0] as string;
    expectRefusal(requested, 'create_openings_from_provisions', { provisionIds: [id] }, 'PEN_NOT_APPROVED');
    expectRefusal(requested, 'create_openings_from_provisions', { provisionIds: ['nope'] }, 'PEN_PROVISION_UNKNOWN');
    const cut = ok(requested, 'create_openings_from_provisions', { provisionIds: [id], includeRequested: true });
    expect(getPenetrations(cut.document).provisions[id]?.realized?.kind).toBe('wall_opening');
    expect(Object.values(cut.document.building?.elements ?? {}).filter((element) => element.category === 'window')).toHaveLength(1);
    expect(data<Found>(cut.document, 'find_penetrations', {}).crossings[0]?.status).toBe('opened');
  });

  it('refuses with PEN_OPENING_REFUSED when the slab cannot take the opening (service at the slab edge)', () => {
    const { doc } = pipeThroughSlab();
    const edge = apply(doc, 'move_building_element', {
      elementIds: Object.values(doc.building?.elements ?? {})
        .filter((element) => element.category === 'pipe')
        .map((element) => element.id),
      delta: [950, 0],
    });
    const requested = apply(edge, 'request_provision', { clearanceMm: 25 });
    const id = getPenetrations(requested).order[0] as string;
    const approved = apply(requested, 'set_provision_status', { provisionIds: [id], status: 'approved' });
    expectRefusal(approved, 'create_openings_from_provisions', {}, 'PEN_OPENING_REFUSED');
  });
});

describe('assign_firestop and check_penetrations', () => {
  it('reports SVC_UNOPENED_CROSSING, then SVC_FIRESTOP_RATING until a seal rated enough is assigned', () => {
    const { doc } = pipeThroughSlab();
    const unopened = data<Check>(doc, 'check_penetrations', {});
    expect(unopened.counts.byCode).toEqual({ SVC_UNOPENED_CROSSING: 1 });
    expect(unopened.findings[0]).toMatchObject({ severity: 'error', fixCommand: 'request_provision' });
    const requested = apply(doc, 'request_provision', { requiredRatingMin: 120 });
    const id = getPenetrations(requested).order[0] as string;
    expect(data<Check>(requested, 'check_penetrations', {}).findings.map((finding) => finding.code)).toEqual(['SVC_FIRESTOP_RATING']);
    const weak = apply(requested, 'assign_firestop', { provisionIds: [id], product: 'Collar 60', ratingMin: 60 });
    expect(data<Check>(weak, 'check_penetrations', {}).counts.byCode).toEqual({ SVC_FIRESTOP_RATING: 1 });
    const strong = apply(requested, 'assign_firestop', { provisionIds: [id], product: 'Collar 120', ratingMin: 120 });
    expect(data<Check>(strong, 'check_penetrations', {}).clean).toBe(true);
    expect(getPenetrations(strong).provisions[id]?.firestop).toEqual({ product: 'Collar 120', ratingMin: 120 });
  });

  it('sets the required rating with the seal and refuses unknown ids / non-mm documents', () => {
    const { doc } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const id = getPenetrations(requested).order[0] as string;
    const sealed = apply(requested, 'assign_firestop', { provisionIds: [id], product: 'P', ratingMin: 30, requiredRatingMin: 90 });
    expect(getPenetrations(sealed).provisions[id]?.requiredRatingMin).toBe(90);
    expect(data<Check>(sealed, 'check_penetrations', {}).counts.byCode).toEqual({ SVC_FIRESTOP_RATING: 1 });
    expectRefusal(requested, 'assign_firestop', { provisionIds: ['nope'], product: 'P', ratingMin: 30 }, 'PEN_PROVISION_UNKNOWN');
    expectRefusal(
      apply(requested, 'set_units', { units: 'm' }),
      'assign_firestop',
      { provisionIds: [id], product: 'P', ratingMin: 30 },
      'PEN_UNITS_UNSUPPORTED',
    );
    expectRefusal(apply(requested, 'set_units', { units: 'm' }), 'check_penetrations', {}, 'PEN_UNITS_UNSUPPORTED');
  });

  it('is clean for a document without services and appears in todo_list as discipline penetrations', () => {
    expect(data<Check>(slabDocument(), 'check_penetrations', {}).clean).toBe(true);
    const { doc } = pipeThroughSlab();
    const todo = data<{ rows: Array<{ code: string }> }>(doc, 'todo_list', { disciplines: ['penetrations'] });
    expect(JSON.stringify(todo)).toContain('SVC_UNOPENED_CROSSING');
  });
});

describe('slice validator', () => {
  it('accepts a stored slice and rejects malformed or inconsistent ones', () => {
    const { doc } = pipeThroughSlab();
    const slice = getPenetrations(apply(doc, 'request_provision', {}));
    expect(penetrationsErrors(slice)).toEqual([]);
    expect(penetrationsErrors(undefined)).toEqual([]);
    expect(penetrationsErrors({ version: 2 }).length).toBeGreaterThan(0);
    expect(penetrationsErrors({ ...slice, order: [] }).join(' ')).toContain('missing');
  });
});
