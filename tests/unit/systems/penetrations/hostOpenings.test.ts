/** Openings cut into gratings and I-section member webs (S3P-STR-08): evaluated mesh, clash boxes, crossing status, re-derivation with the member. */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { gratedFrame } from '../../plant/structures/accessFixtures';
import { createEmptyDocument } from '@core/model/types';

function volumeOf(doc: CadDocument, elementId: string): number {
  const element = doc.building?.elements[elementId];
  let volume = 0;
  for (const id of element?.entityIds ?? []) {
    const entity = doc.entities[id];
    if (entity?.kind !== 'mesh') continue;
    const { positions, indices } = entity.mesh;
    const p = (i: number): [number, number, number] => [
      positions[i * 3] as number,
      positions[i * 3 + 1] as number,
      positions[i * 3 + 2] as number,
    ];
    for (let k = 0; k < indices.length; k += 3) {
      const [a, b, c] = [p(indices[k] as number), p(indices[k + 1] as number), p(indices[k + 2] as number)];
      volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6;
    }
  }
  return Math.abs(volume);
}

const clashes = (doc: CadDocument): number => (data<{ clashes: unknown[] }>(doc, 'check_clashes', {}).clashes ?? []).length;

function beamWithPipe(axis: 'web' | 'vertical'): { doc: CadDocument; beam: string } {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE400', start: [0, 0, 3800], end: [6000, 0, 3800] });
  const beam = doc.building?.elementOrder[0] as string;
  doc = apply(doc, 'add_pipe_run', {
    points:
      axis === 'web'
        ? [
            [3000, -1000, 3800],
            [3000, 1000, 3800],
          ]
        : [
            [3000, 0, 3000],
            [3000, 0, 4600],
          ],
    dn: 100,
  });
  return { doc, beam };
}

const cut = (doc: CadDocument): CadDocument => {
  const requested = apply(doc, 'request_provision', {});
  const ids = getPenetrations(requested).order;
  return ok(apply(requested, 'set_provision_status', { provisionIds: ids, status: 'approved' }), 'create_openings_from_provisions', {})
    .document;
};

describe('web holes in I-section members', () => {
  it('cuts the member mesh, its clash boxes and opens the crossing: the pipe through the web no longer clashes', () => {
    const { doc, beam } = beamWithPipe('web');
    const before = volumeOf(doc, beam);
    expect(clashes(doc)).toBeGreaterThan(0);
    const holed = cut(doc);
    const radius = (114.3 + 50) / 2;
    expect(before - volumeOf(holed, beam)).toBeGreaterThan(Math.PI * radius * radius * 8.6 * 0.95);
    expect(before - volumeOf(holed, beam)).toBeLessThan(Math.PI * radius * radius * 8.6 * 1.1);
    const [id] = getPenetrations(holed).order as [string];
    expect(getPenetrations(holed).provisions[id]?.realized).toMatchObject({ kind: 'member_opening', hole: { round: true } });
    expect(data<{ crossings: Array<{ status: string }> }>(holed, 'find_penetrations', {}).crossings[0]?.status).toBe('opened');
    expect(clashes(holed)).toBe(0);
  });

  it('re-derives with the member: the hole moves with a moved member and is removed with its provision', () => {
    const { doc, beam } = beamWithPipe('web');
    const holed = cut(doc);
    const volume = volumeOf(holed, beam);
    const moved = apply(holed, 'move_building_element', { elementIds: [beam], delta: [0, 300] });
    expect(volumeOf(moved, beam)).toBeCloseTo(volume, 3);
    expect(getPenetrations(moved).provisions[getPenetrations(moved).order[0] as string]?.realized?.hole).toEqual(
      getPenetrations(holed).provisions[getPenetrations(holed).order[0] as string]?.realized?.hole,
    );
    const removed = apply(holed, 'remove_provision', { provisionIds: getPenetrations(holed).order });
    expect(volumeOf(removed, beam)).toBeGreaterThan(volume + 100000);
  });

  it('refuses a service that does not cross the web, and records a hollow section', () => {
    const { doc } = beamWithPipe('vertical');
    const requested = apply(doc, 'request_provision', {});
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    expectRefusal(approved, 'create_openings_from_provisions', {}, 'PEN_OPENING_REFUSED');
    let tube = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    tube = apply(tube, 'add_steel_member', { profile: 'RHS200x100x6', start: [0, 0, 3800], end: [6000, 0, 3800] });
    tube = apply(tube, 'add_pipe_run', {
      points: [
        [3000, -1000, 3800],
        [3000, 1000, 3800],
      ],
      dn: 50,
    });
    const record = cut(tube);
    expect(getPenetrations(record).provisions[getPenetrations(record).order[0] as string]?.realized?.kind).toBe('record');
  });

  it('refuses a void deeper than the web and a second hole that overlaps the first', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE200', start: [0, 0, 3800], end: [6000, 0, 3800] });
    doc = apply(doc, 'add_pipe_run', {
      points: [
        [3000, -1000, 3800],
        [3000, 1000, 3800],
      ],
      dn: 150,
    });
    const requested = apply(doc, 'request_provision', { clearanceMm: 25 });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    expectRefusal(approved, 'create_openings_from_provisions', {}, 'PEN_OPENING_REFUSED');
    const { doc: base } = beamWithPipe('web');
    const second = apply(base, 'add_pipe_run', {
      points: [
        [3050, -1000, 3800],
        [3050, 1000, 3800],
      ],
      dn: 50,
    });
    const requestedTwo = apply(second, 'request_provision', {});
    const approvedTwo = apply(requestedTwo, 'set_provision_status', {
      provisionIds: getPenetrations(requestedTwo).order,
      status: 'approved',
    });
    const result = ok(approvedTwo, 'create_openings_from_provisions', {});
    expect(result.summary).toContain('overlaps another web hole');
  });
});

describe('openings in gratings', () => {
  function gratingWithPipe(): { doc: CadDocument; grating: string } {
    const { doc: frame, ids } = gratedFrame();
    const grating = frame.building?.elements[ids[0] as string];
    if (grating?.category !== 'grating') throw new Error('no grating');
    const level = frame.building?.levels[grating.levelId];
    const [cx, cy] = [
      grating.boundary.reduce((sum, point) => sum + point[0], 0) / grating.boundary.length,
      grating.boundary.reduce((sum, point) => sum + point[1], 0) / grating.boundary.length,
    ];
    const top = (level?.elevation ?? 0) + grating.topOffset;
    return {
      doc: apply(frame, 'add_pipe_run', {
        points: [
          [cx, cy, top - 500],
          [cx, cy, top + 500],
        ],
        dn: 50,
      }),
      grating: grating.id,
    };
  }

  it('cuts the panel mesh with the opening and opens the crossing; removing the provision restores the panel', () => {
    const { doc, grating } = gratingWithPipe();
    const before = volumeOf(doc, grating);
    const holed = cut(doc);
    expect(volumeOf(holed, grating)).toBeLessThan(before);
    expect(getPenetrations(holed).provisions[getPenetrations(holed).order[0] as string]?.realized?.kind).toBe('grating_opening');
    expect(
      data<{ crossings: Array<{ hostKind: string; status: string }> }>(holed, 'find_penetrations', { hostKinds: ['grating'] }).crossings[0]
        ?.status,
    ).toBe('opened');
    const removed = apply(holed, 'remove_provision', { provisionIds: getPenetrations(holed).order });
    expect(volumeOf(removed, grating)).toBeCloseTo(before, 3);
  });
});
