/** Round-4 review regressions (S3P-M9): member / grating holes never hide a real clash, hosts keep their mesh, tapered splits, sleeve parts in the graph, purity, fixed points. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { reconcileProvisions } from '@aec/systems/penetrations/reconcile';
import { reconcileSteelConnections } from '@aec/industrial/connections/assembly/reconcile';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { findProfile } from '@aec/steel/profiles';
import { apply, data, ok } from '../../../helpers/commandAssertions';
import { gratedFrame } from '../../plant/structures/accessFixtures';
import { beamWithWebPipe, cutAll, penetrationsSeedDocument, pipeThroughSlab } from './fixtures';

const clashes = (doc: CadDocument): string[] =>
  (data<{ clashes: Array<{ a: string; b: string }> }>(doc, 'check_clashes', {}).clashes ?? []).map((clash) => `${clash.a}|${clash.b}`);
const codes = (doc: CadDocument): string[] =>
  data<{ findings: Array<{ code: string }> }>(doc, 'check_penetrations', {}).findings.map((finding) => finding.code);
const volumeOf = (doc: CadDocument, id: string): number => {
  let volume = 0;
  for (const entityId of doc.building?.elements[id]?.entityIds ?? []) {
    const entity = doc.entities[entityId];
    if (entity?.kind !== 'mesh') continue;
    const { positions, indices } = entity.mesh;
    const p = (i: number): number[] => [positions[i * 3] as number, positions[i * 3 + 1] as number, positions[i * 3 + 2] as number];
    for (let k = 0; k < indices.length; k += 3) {
      const [a, b, c] = [p(indices[k] as number), p(indices[k + 1] as number), p(indices[k + 2] as number)] as [
        number[],
        number[],
        number[],
      ];
      volume +=
        (a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)) / 6;
    }
  }
  return Math.abs(volume);
};

describe('a member hole exempts only while it exists', () => {
  it('moving the member along its axis puts the pipe through solid web again: clashes equal the document without any provision', () => {
    const { doc, beam } = beamWithWebPipe('IPE600');
    const holed = cutAll(doc);
    expect(clashes(holed)).toEqual([]);
    const moved = apply(holed, 'move_building_element', { elementIds: [beam], delta: [2000, 0] });
    const bare = apply(doc, 'move_building_element', { elementIds: [beam], delta: [2000, 0] });
    expect(clashes(moved)).toEqual(clashes(bare));
    expect(clashes(moved).length).toBeGreaterThan(0);
    expect(codes(moved)).not.toEqual([]);
  });

  it.each(['RHS300x200x10', 'WIT400-600x200x8x12'])('re-profiling the member to %s releases the hole and the clash returns', (profile) => {
    const { doc, beam } = beamWithWebPipe('IPE600');
    const holed = cutAll(doc);
    const reprofiled = apply(holed, 'update_steel_member', { memberId: beam, profile });
    const bare = apply(doc, 'update_steel_member', { memberId: beam, profile });
    expect(clashes(reprofiled)).toEqual(clashes(bare));
    const [id] = getPenetrations(reprofiled).order as [string];
    expect(getPenetrations(reprofiled).provisions[id]?.realized?.kind).not.toBe('member_opening');
    expect(
      data<{ crossings: Array<{ status: string }> }>(reprofiled, 'find_penetrations', {}).crossings.every(
        (crossing) => crossing.status !== 'opened',
      ),
    ).toBe(true);
  });

  it('the penetrations seed (a sleeve on a slab and a cut web hole) keeps its clash count under moving and re-profiling the beam', () => {
    const seed = penetrationsSeedDocument();
    const beam = seed.building?.elementOrder.find((id) => seed.building?.elements[id]?.category === 'member') as string;
    const noProvision = (edit: (d: CadDocument) => CadDocument): CadDocument => {
      const { systems, ...rest } = seed;
      void systems;
      return edit(rest as CadDocument);
    };
    for (const edit of [
      (d: CadDocument): CadDocument => apply(d, 'move_building_element', { elementIds: [beam], delta: [1500, 0] }),
      (d: CadDocument): CadDocument => apply(d, 'update_steel_member', { memberId: beam, profile: 'RHS300x200x10' }),
    ]) {
      const after = clashes(edit(seed));
      const bare = clashes(noProvision(edit));
      expect(after.filter((clash) => clash.includes(beam))).toEqual(bare.filter((clash) => clash.includes(beam)));
    }
  });
});

describe('hosts keep their mesh when a hole falls outside them', () => {
  it('shortening the member releases the hole and keeps the mesh; splitting re-bases the hole onto its piece', () => {
    const { doc, beam } = beamWithWebPipe();
    const holed = cutAll(doc);
    const short = apply(holed, 'update_steel_member', { memberId: beam, end: [2000, 0, 3800] });
    expect(volumeOf(short, beam)).toBeGreaterThan(0);
    expect(getPenetrations(short).provisions[getPenetrations(short).order[0] as string]?.realized).toBeUndefined();
    const split = ok(holed, 'split_member', { memberId: beam, at: [2000] });
    const pieces = (split.data as { pieces: string[] }).pieces;
    const [id] = getPenetrations(split.document).order as [string];
    const provision = getPenetrations(split.document).provisions[id];
    expect(provision?.hostId).toBe(pieces[1]);
    expect(provision?.realized).toMatchObject({ kind: 'member_opening', hostId: pieces[1], hole: { alongMm: 1000 } });
    expect(volumeOf(split.document, pieces[0] as string)).toBeGreaterThan(0);
    expect(volumeOf(split.document, pieces[1] as string)).toBeGreaterThan(0);
    expect(
      data<{ crossings: Array<{ status: string; hostId: string }> }>(split.document, 'find_penetrations', {}).crossings[0],
    ).toMatchObject({ status: 'opened', hostId: pieces[1] });
    const straddle = ok(holed, 'split_member', { memberId: beam, at: [3000] });
    expect(getPenetrations(straddle.document).provisions[id]?.realized).toBeUndefined();
  });

  it('a grating moved far from its opening keeps its panel mesh', () => {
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
    const holed = cutAll(piped);
    const moved = apply(holed, 'move_building_element', { elementIds: [grating.id], delta: [1500, 0] });
    expect(volumeOf(moved, grating.id)).toBeGreaterThan(0);
  });
});

describe('splitting a tapered member', () => {
  it('gives each piece its interpolated end designation: the pieces add up to the original volume', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'WIT600-1000x300x10x20', start: [0, 0, 3000], end: [8000, 0, 3000] });
    const beam = doc.building?.elementOrder[0] as string;
    const split = ok(doc, 'split_member', { memberId: beam, at: [2000, 4000] });
    const pieces = (split.data as { pieces: string[] }).pieces;
    const profiles = pieces.map((id) => {
      const element = split.document.building?.elements[id];
      return element?.category === 'member' ? element.profile : '';
    });
    expect(profiles).toEqual(['WIT600-700x300x10x20', 'WIT700-800x300x10x20', 'WIT800-1000x300x10x20']);
    const volume = pieces.reduce((sum, id) => sum + volumeOf(split.document, id), 0);
    expect(volume).toBeCloseTo(volumeOf(doc, beam), -3);
    let cone = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    cone = apply(cone, 'add_steel_member', { profile: 'CONE600-300x12', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
    const cut = ok(cone, 'split_member', { memberId: cone.building?.elementOrder[0] as string, at: [1000] });
    const names = (cut.data as { pieces: string[] }).pieces.map((id) => {
      const element = cut.document.building?.elements[id];
      return element?.category === 'member' ? element.profile : '';
    });
    expect(names).toEqual(['CONE600-525x12', 'CONE525-300x12']);
    expect(findProfile('CONE600-525x12')?.taper?.end.h).toBe(525);
  });
});

describe('the sleeve part and the piping graph', () => {
  it('an approved sleeve does not add a connected group nor a bodiless IFC part', async () => {
    const { insulatedLineThroughSlab } = await import('./fixtures');
    const { doc } = insulatedLineThroughSlab(30);
    const requested = apply(doc, 'request_provision', { type: 'sleeve' });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    const groups = (d: CadDocument): number => (data<{ components: unknown[] }>(d, 'piping_connectivity', {}).components ?? []).length;
    expect(groups(approved)).toBe(groups(doc));
    const bodiless = (d: CadDocument): number => data<{ piping: { bodiless: number } }>(d, 'export_ifc', {}).piping.bodiless;
    expect(bodiless(approved)).toBe(bodiless(doc));
  });
});

describe('fixed points and ordering', () => {
  it('a command result is a fixed point of the penetrations and steel connection reconciles', () => {
    const { doc, beam } = beamWithWebPipe('IPE600');
    const holed = cutAll(doc);
    const moved = execute(holed, 'move_building_element', { elementIds: [beam], delta: [500, 0] });
    expect(reconcileProvisions(holed, moved.document).document).toBe(moved.document);
    expect(reconcileSteelConnections(holed, moved.document).document).toBe(moved.document);
    const { doc: frame } = pipeThroughSlab();
    const column = apply(frame, 'add_steel_member', { profile: 'IPE300', start: [3000, 3000, 0], end: [3000, 3000, 4000], role: 'column' });
    const joined = apply(
      apply(column, 'add_steel_member', { profile: 'IPE300', start: [3170, 3000, 3800], end: [8000, 3000, 3800] }),
      'connect_members',
      { type: 'flush' },
    );
    const shifted = execute(joined, 'move_building_element', { elementIds: [joined.building?.elementOrder[1] as string], delta: [300, 0] });
    expect(reconcileSteelConnections(joined, shifted.document).document).toBe(shifted.document);
    expect(reconcileProvisions(joined, shifted.document).document).toBe(shifted.document);
  });
});

describe('legacy elements, summaries, IFC length', () => {
  it('a legacy pipe through a wall is exempt once approved (element id keys), and the cut summary counts per kind and names the host', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'draw_walls', {
      points: [
        [5000, -2000],
        [5000, 2000],
      ],
      thickness: 200,
      height: 3000,
    });
    doc = apply(doc, 'add_pipe_run', {
      points: [
        [4000, 0, 1500],
        [6000, 0, 1500],
      ],
      dn: 100,
    });
    expect(clashes(doc).length).toBeGreaterThan(0);
    const requested = apply(doc, 'request_provision', {});
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    expect(clashes(approved)).toEqual([]);
    const result = ok(approved, 'create_openings_from_provisions', {});
    expect(result.summary).toContain('1 wall opening(s)');
    expect(result.affected).toContain(doc.building?.elementOrder[0]);
  });

  it('the IFC sleeve has the takeoff length of the provision', () => {
    const { doc } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', { type: 'sleeve' });
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    const ifc = data<{ ifc: string }>(approved, 'export_ifc', {}).ifc;
    const length = getPenetrations(approved).provisions[getPenetrations(approved).order[0] as string]?.sleeveLengthMm;
    expect(length).toBeCloseTo(200, 3);
    expect(ifc).toMatch(/IFCEXTRUDEDAREASOLID\(#\d+,#\d+,#\d+,200\.\)/);
    expect(ifc).toMatch(/IFCEXTRUDEDAREASOLID\(#\d+,#\d+,#\d+,220\.\)/);
  });
});

describe('purity of the M9 commands', () => {
  it('create_openings_from_provisions, remove_provision, connect_members, add_assembly_connections, remove_steel_connection, split_member and split_members_at_nodes do not touch their input', () => {
    const { doc } = pipeThroughSlab();
    const requested = apply(doc, 'request_provision', {});
    const approved = apply(requested, 'set_provision_status', { provisionIds: getPenetrations(requested).order, status: 'approved' });
    const column = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    const frame = apply(
      apply(
        apply(column, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' }),
        'add_steel_member',
        { profile: 'IPE300', start: [170, 0, 3800], end: [5000, 0, 3800] },
      ),
      'add_steel_member',
      { profile: 'IPE200', start: [3000, 0, 0], end: [3000, 0, 3600], role: 'column' },
    );
    const connected = apply(frame, 'add_assembly_connections', { memberIds: ['member-2'] });
    const calls: Array<[CadDocument, string, Record<string, unknown>]> = [
      [approved, 'create_openings_from_provisions', {}],
      [approved, 'remove_provision', { provisionIds: getPenetrations(approved).order }],
      [frame, 'connect_members', { memberIds: ['member-2'] }],
      [frame, 'add_assembly_connections', { memberIds: ['member-2'] }],
      [connected, 'remove_steel_connection', { memberIds: ['member-2'] }],
      [frame, 'split_member', { memberId: 'member-2', at: [1000] }],
      [frame, 'split_members_at_nodes', {}],
    ];
    for (const [input, name, params] of calls) {
      const before = JSON.stringify(input);
      const result = execute(input, name, params);
      expect(result.rejected, `${name}: ${result.summary}`).toBeUndefined();
      expect(JSON.stringify(input), name).toBe(before);
      expect(result.document, name).not.toBe(input);
    }
  });
});
