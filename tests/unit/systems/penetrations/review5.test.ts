/** Round-5 review regressions (S3P-M9): per-box exemptions of legacy elements, grating openings in the panel frame, linear host-opening bookkeeping, sleeve cleanup, short taper pieces. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { penetrationsPlugin } from '@aec/index';
import { getPenetrations, type Provision } from '@aec/systems/penetrations/model';
import { findProfile, taperedPieceDesignation } from '@aec/steel/profiles';
import { apply, data } from '../../../helpers/commandAssertions';
import { timeBudgetMs } from '../../../helpers/timeBudget';
import { gratedFrame } from '../../plant/structures/accessFixtures';
import { penetrationsSeedDocument, pipeThroughSlab } from './fixtures';

const clashes = (doc: CadDocument): string[] =>
  (data<{ clashes: Array<{ a: string; b: string }> }>(doc, 'check_clashes', {}).clashes ?? []).map((clash) => `${clash.a}|${clash.b}`);
const codes = (doc: CadDocument): string[] =>
  data<{ findings: Array<{ code: string }> }>(doc, 'check_penetrations', {}).findings.map((finding) => finding.code);

/** Approve and cut the provisions of crossings with ordinal in `ordinals` of `serviceId`. */
function cutOrdinals(doc: CadDocument, serviceId: string, ordinals: readonly number[]): CadDocument {
  let current = doc;
  for (const ordinal of ordinals) current = apply(current, 'request_provision', { crossing: { runId: serviceId, ordinal } });
  const ids = getPenetrations(current).order;
  return apply(apply(current, 'set_provision_status', { provisionIds: ids, status: 'approved' }), 'create_openings_from_provisions', {});
}

function uPipeThroughBeam(): { doc: CadDocument; pipe: string } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE400', start: [0, 0, 3800], end: [6000, 0, 3800] });
  doc = apply(doc, 'add_pipe_run', {
    points: [
      [2000, -1000, 3800],
      [2000, 1000, 3800],
      [2600, 1000, 3800],
      [2600, -1000, 3800],
    ],
    dn: 50,
  });
  return { doc, pipe: doc.building?.elementOrder.at(-1) as string };
}

describe('exemptions are per box', () => {
  it('a U pipe crossing a member twice keeps its clash while only one crossing is cut, and loses it when both are', () => {
    const { doc, pipe } = uPipeThroughBeam();
    const crossings = data<{ crossings: unknown[] }>(doc, 'find_penetrations', {}).crossings;
    expect(crossings).toHaveLength(2);
    expect(clashes(doc).length).toBeGreaterThan(0);
    const one = cutOrdinals(doc, pipe, [0]);
    expect(clashes(one).length).toBeGreaterThan(0);
    expect(codes(one)).toContain('SVC_UNOPENED_CROSSING');
    expect(clashes(cutOrdinals(doc, pipe, [0, 1]))).toEqual([]);
  });

  it('the same holds for a U pipe through a grating panel', () => {
    const { doc: frame, ids } = gratedFrame();
    const grating = frame.building?.elements[ids[0] as string];
    if (grating?.category !== 'grating') throw new Error('no grating');
    const xs = grating.boundary.map((point) => point[0]);
    const ys = grating.boundary.map((point) => point[1]);
    const [cx, cy] = [(Math.min(...xs) + Math.max(...xs)) / 2, (Math.min(...ys) + Math.max(...ys)) / 2];
    const top = (frame.building?.levels[grating.levelId]?.elevation ?? 0) + grating.topOffset;
    const piped = apply(frame, 'add_pipe_run', {
      points: [
        [cx - 150, cy, top - 400],
        [cx - 150, cy, top + 400],
        [cx + 150, cy, top + 400],
        [cx + 150, cy, top - 400],
      ],
      dn: 50,
    });
    const pipe = piped.building?.elementOrder.at(-1) as string;
    const crossings = data<{ crossings: Array<{ hostKind: string }> }>(piped, 'find_penetrations', { hostKinds: ['grating'] }).crossings;
    expect(crossings).toHaveLength(2);
    const bare = clashes(piped).filter((clash) => clash.includes(grating.id));
    const one = clashes(cutOrdinals(piped, pipe, [0])).filter((clash) => clash.includes(grating.id));
    if (bare.length > 0) expect(one.length).toBeGreaterThan(0);
    expect(clashes(cutOrdinals(piped, pipe, [0, 1])).filter((clash) => clash.includes(grating.id))).toEqual([]);
  });
});

describe('the penetrations seed', () => {
  it('keeps the clash of the U pipe crossing that was not cut', () => {
    const seed = penetrationsSeedDocument();
    const [uId] = seed.building?.elementOrder.filter((id) => seed.building?.elements[id]?.category === 'pipe').slice(-1) ?? [];
    expect(clashes(seed).some((clash) => clash.includes(uId as string))).toBe(true);
  });
});

describe('a grating opening moves with its panel', () => {
  it.each([
    [0, 100],
    [0, 300],
    [0, 800],
  ])('moving the panel by [%d, %d] leaves the pipe through solid grating: clashes equal the document without provision', (dx, dy) => {
    const { doc: frame, ids } = gratedFrame();
    const grating = frame.building?.elements[ids[0] as string];
    if (grating?.category !== 'grating') throw new Error('no grating');
    const [cx, cy] = [
      grating.boundary.reduce((sum, point) => sum + point[0], 0) / grating.boundary.length,
      grating.boundary.reduce((sum, point) => sum + point[1], 0) / grating.boundary.length,
    ];
    const top = (frame.building?.levels[grating.levelId]?.elevation ?? 0) + grating.topOffset;
    const piped = apply(frame, 'add_pipe_run', {
      points: [
        [cx, cy, top - 500],
        [cx, cy, top + 500],
      ],
      dn: 50,
    });
    const cut = apply(
      apply(apply(piped, 'request_provision', {}), 'set_provision_status', {
        provisionIds: getPenetrations(apply(piped, 'request_provision', {})).order,
        status: 'approved',
      }),
      'create_openings_from_provisions',
      {},
    );
    const move = { elementIds: [grating.id], delta: [dx, dy] };
    const moved = apply(cut, 'move_building_element', move);
    const bare = apply(piped, 'move_building_element', move);
    expect(clashes(moved)).toEqual(clashes(bare));
    expect(
      data<{ crossings: Array<{ hostKind: string; status: string }> }>(moved, 'find_penetrations', {
        hostKinds: ['grating'],
      }).crossings.every((c) => c.status !== 'opened'),
    ).toBe(true);
    expect(codes(moved)).not.toEqual([]);
  });
});

describe('host-opening bookkeeping stays linear', () => {
  it('1000 realized member holes cost a command under the budget', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE600', start: [0, 0, 3800], end: [1_200_000, 0, 3800] });
    const member = doc.building?.elementOrder[0] as string;
    const provisions: Record<string, Provision> = {};
    const order: string[] = [];
    for (let k = 0; k < 1000; k++) {
      const id = `provision-${k}`;
      order.push(id);
      provisions[id] = {
        id,
        type: 'opening',
        status: 'built',
        sourceId: `run-${k}`,
        hostId: member,
        serviceKind: 'pipe',
        crossingKey: `run-${k}|${member}|0`,
        clearanceMm: 25,
        point: [1000 * (k + 1), 0, 3800],
        axis: [0, 1, 0],
        uAxis: [1, 0, 0],
        shape: 'round',
        sizeMm: [150, 150],
        sleeveLengthMm: 200,
        realized: {
          kind: 'member_opening',
          hostId: member,
          hole: { alongMm: 1000 * (k + 1), acrossMm: 0, widthMm: 150, heightMm: 150, round: true },
        },
      };
    }
    const big: CadDocument = { ...doc, systems: { ...doc.systems, penetrations: { version: 1, provisions, order } } };
    apply(big, 'add_layer', { name: 'warm-up' });
    const started = performance.now();
    apply(big, 'add_layer', { name: 'timed' });
    expect(performance.now() - started).toBeLessThan(timeBudgetMs(250));
  });
});

describe('leftovers and short pieces', () => {
  it('sleeve bodies are removed when the penetrations slice disappears', () => {
    const { doc } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', { type: 'sleeve' });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    expect(Object.keys(approved.entities).some((id) => id.endsWith('/sleeve'))).toBe(true);
    const { penetrations, ...rest } = approved.systems ?? {};
    void penetrations;
    const next: CadDocument = { ...approved, systems: rest };
    const reconciled = penetrationsPlugin.document?.reconcile?.(approved, next);
    expect(Object.keys(reconciled?.document.entities ?? {}).some((id) => id.endsWith('/sleeve'))).toBe(false);
    expect(reconciled?.document.order.some((id) => id.endsWith('/sleeve'))).toBe(false);
  });

  it('a piece of a gentle taper whose rounded ends are equal is the untapered designation, and it resolves', () => {
    const tapered = findProfile('WIT600-600.2x300x10x20');
    expect(tapered?.taper).toBeDefined();
    expect(taperedPieceDesignation(tapered as NonNullable<typeof tapered>, 0, 0.001)).toBe('WI600x300x10x20');
    expect(findProfile(taperedPieceDesignation(tapered as NonNullable<typeof tapered>, 0, 0.001))?.taper).toBeUndefined();
    const cone = findProfile('CONE600-600.2x12');
    expect(taperedPieceDesignation(cone as NonNullable<typeof cone>, 0, 0.001)).toBe('CAN600x12');
  });
});
