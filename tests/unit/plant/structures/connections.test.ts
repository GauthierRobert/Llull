/** connect_members / add_assembly_connections / split_member / steel_connection_takeoff (FR-S3P-48, S3P-STR-03, 04, 15). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getSteelConnections } from '@aec/industrial/connections/assembly/model';
import { steelConnectionsErrors } from '@aec/industrial/connections/assembly/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';

interface Row {
  id: string;
  kind: string;
  memberId: string;
  end: string;
  supportId: string;
  frameType?: string;
  movedByMm?: number[];
  cope: { depthMm: number; lengthMm: number } | null;
  detail?: {
    boltCount: number;
    massKg: number;
    copeRemovedKg: number;
    plateThicknessMm?: number;
    angleLegMm?: number;
    weldLengthMm: number;
  };
}
interface Made {
  connections: Row[];
  skipped: Array<{ memberId: string; reason: string }>;
  totals: { count: number; byKind: Record<string, number>; bolts: number; massKg: number; copeRemovedKg: number };
}

const lastId = (doc: CadDocument): string => doc.building?.elementOrder.at(-1) as string;
const member = (doc: CadDocument, params: Record<string, unknown>): { doc: CadDocument; id: string } => {
  const next = apply(doc, 'add_steel_member', params);
  return { doc: next, id: lastId(next) };
};
const start = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });

/** Column IPE300 (0, 0, 0..4000) and a beam IPE300 along +X whose start is 20 mm clear of the column face (x = 170). */
function columnAndBeam(): { doc: CadDocument; column: string; beam: string } {
  const column = member(start(), { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  const beam = member(column.doc, { profile: 'IPE300', start: [170, 0, 3800], end: [5000, 0, 3800] });
  return { doc: beam.doc, column: column.id, beam: beam.id };
}

/** Girder IPE400 along +Y at x 5000 and a secondary IPE300 along +X ending 10 mm before the girder flange, tops flush (z 4000). */
function girderAndSecondary(): { doc: CadDocument; girder: string; secondary: string } {
  const girder = member(start(), { profile: 'IPE400', start: [5000, -3000, 3800], end: [5000, 3000, 3800] });
  const secondary = member(girder.doc, { profile: 'IPE300', start: [0, 0, 3850], end: [4900, 0, 3850] });
  return { doc: secondary.doc, girder: girder.id, secondary: secondary.id };
}

describe('connect_members', () => {
  const beamStart = (doc: CadDocument, beam: string): readonly number[] => {
    const element = doc.building?.elements[beam];
    return element?.category === 'member' ? element.start : [];
  };

  it('moves the end to the support axis, face or face + gap along the member own axis and records frame connections', () => {
    const { doc, beam } = columnAndBeam();
    const before = JSON.stringify(doc);
    const axis = ok(doc, 'connect_members', { memberIds: [beam], type: 'axis_along' });
    expect(JSON.stringify(doc)).toBe(before);
    expect(beamStart(axis.document, beam)).toEqual([0, 0, 3800]);
    const flush = ok(doc, 'connect_members', { memberIds: [beam], type: 'flush' });
    expect(beamStart(flush.document, beam)[0]).toBeCloseTo(150, 6);
    const gap = apply(doc, 'connect_members', { memberIds: [beam], type: 'gap', gapMm: 30 });
    expect(beamStart(gap, beam)[0]).toBeCloseTo(180, 6);
    const record = (flush.data as Made).connections[0] as Row;
    expect(record).toMatchObject({ kind: 'frame', memberId: beam, end: 'start', frameType: 'flush' });
    expect(record.movedByMm?.[0]).toBeCloseTo(-20, 6);
    expect(Object.keys(getSteelConnections(flush.document).connections)).toHaveLength(1);
  });

  it('autoconnects every end of the document by tolerance and replaces a record per end', () => {
    const { doc } = columnAndBeam();
    const first = ok(doc, 'connect_members', { type: 'axis_along' });
    expect((first.data as Made).connections.length).toBeGreaterThanOrEqual(1);
    const ids = Object.keys(getSteelConnections(first.document).connections);
    const again = apply(first.document, 'connect_members', { type: 'flush' });
    expect(Object.keys(getSteelConnections(again).connections)).toEqual(expect.arrayContaining(ids.slice(0, 1)));
  });

  it('seats a member on the support top', () => {
    const column = member(start(), { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 3800], role: 'column' });
    const beam = member(column.doc, { profile: 'IPE300', start: [0, 0, 4200], end: [5000, 0, 4200] });
    const seated = apply(beam.doc, 'connect_members', { memberIds: [beam.id], type: 'seated', toleranceMm: 500 });
    const element = seated.building?.elements[beam.id];
    expect(element?.category === 'member' ? element.start[2] : 0).toBeCloseTo(3950, 6);
    const above = member(column.doc, { profile: 'IPE300', start: [0, 0, 3000], end: [5000, 0, 3000] });
    expectRefusal(above.doc, 'connect_members', { memberIds: [above.id], type: 'seated', toleranceMm: 500 }, 'SCN_SEAT_UNSUPPORTED');
  });

  it('refuses unknown members, no node, no members and a non-mm document', () => {
    const { doc, beam } = columnAndBeam();
    expectRefusal(doc, 'connect_members', { memberIds: ['nope'] }, 'SCN_MEMBER_UNKNOWN', 'memberIds');
    expectRefusal(doc, 'connect_members', { memberIds: [beam], toleranceMm: 1 }, 'SCN_NO_NODE', 'toleranceMm');
    expectRefusal(start(), 'connect_members', {}, 'SCN_NO_MEMBER');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'connect_members', {}, 'SCN_UNITS_UNSUPPORTED');
  });
});

describe('add_assembly_connections', () => {
  it('picks a shear clip for a beam framing into a column and sizes it from the rule table', () => {
    const { doc, beam, column } = columnAndBeam();
    const result = ok(doc, 'add_assembly_connections', { memberIds: [beam] });
    const made = result.data as Made;
    expect(made.connections).toHaveLength(1);
    expect(made.connections[0]).toMatchObject({ kind: 'shear_clip', memberId: beam, end: 'start', supportId: column, cope: null });
    expect(made.connections[0]?.detail).toMatchObject({ angleLegMm: 90, boltCount: 6 });
    expect(made.connections[0]?.detail?.massKg).toBeCloseTo((2 * 10 * (2 * 90 - 10) * 180 * 7850) / 1e9, 3);
    expect(result.affected[0]).toBe(made.connections[0]?.id);
  });

  it('copes a flush supported beam into its girder and forces a fin plate', () => {
    const { doc, secondary, girder } = girderAndSecondary();
    const clip = ok(doc, 'add_assembly_connections', { memberIds: [secondary] }).data as Made;
    expect(clip.connections[0]?.supportId).toBe(girder);
    expect(clip.connections[0]?.cope).toEqual({ depthMm: 28.5, lengthMm: 100 });
    expect(clip.connections[0]?.detail?.copeRemovedKg).toBeGreaterThan(0);
    const fin = ok(doc, 'add_assembly_connections', { memberIds: [secondary], kind: 'fin_plate' }).data as Made;
    expect(fin.connections[0]).toMatchObject({ kind: 'fin_plate' });
    expect(fin.connections[0]?.detail?.plateThicknessMm).toBe(10);
    expect(fin.connections[0]?.detail?.weldLengthMm).toBeGreaterThan(0);
    const bare = ok(doc, 'add_assembly_connections', { memberIds: [secondary], cope: false }).data as Made;
    expect(bare.connections[0]?.cope).toBeNull();
  });

  it('picks a gusset for a brace and one splice for two collinear members, no duplicate', () => {
    const column = member(start(), { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
    const brace = member(column.doc, { profile: 'CHS76.1x3.6', start: [160, 0, 2000], end: [3000, 0, 0], role: 'brace' });
    const gusset = ok(brace.doc, 'add_assembly_connections', { memberIds: [brace.id] }).data as Made;
    expect(gusset.connections[0]).toMatchObject({ kind: 'gusset' });
    expect(gusset.connections[0]?.detail?.plateThicknessMm).toBe(12);
    const a = member(start(), { profile: 'IPE300', start: [0, 0, 3000], end: [3000, 0, 3000] });
    const b = member(a.doc, { profile: 'IPE300', start: [3000, 0, 3000], end: [6000, 0, 3000] });
    const splice = ok(b.doc, 'add_assembly_connections', {}).data as Made;
    expect(splice.connections.map((row) => row.kind)).toEqual(['splice']);
    expect(splice.connections[0]?.detail?.boltCount).toBe(24);
    const tube = member(start(), { profile: 'SHS100x5', start: [0, 0, 3000], end: [3000, 0, 3000] });
    const tube2 = member(tube.doc, { profile: 'SHS100x5', start: [3000, 0, 3000], end: [6000, 0, 3000] });
    expect(ok(tube2.doc, 'add_assembly_connections', { kind: 'splice', memberIds: [tube.id] }).affected[0]).toContain('steelcon');
  });

  it('leaves a column head under a beam to a bearing joint: no clip on the column, the beam framing into it still gets one', () => {
    // sugar factory deaerator deck: column to top of steel, the IPE500 starting on its axis
    const column = member(start(), { profile: 'HEB300', start: [0, 0, 0], end: [0, 0, 11968], role: 'column' });
    const beam = member(column.doc, { profile: 'IPE500', start: [0, 0, 11718], end: [6000, 0, 11718] });
    const made = ok(beam.doc, 'add_assembly_connections', {}).data as Made;
    expect(made.connections.map((row) => [row.kind, row.memberId])).toEqual([['shear_clip', beam.id]]);
    expect(made.skipped).toEqual([expect.objectContaining({ memberId: column.id, reason: expect.stringContaining('bearing joint') })]);
    const forced = ok(beam.doc, 'add_assembly_connections', { memberIds: [column.id], kind: 'shear_clip' });
    expect((forced.data as Made).connections.map((row) => [row.kind, row.memberId, row.end])).toEqual([['shear_clip', column.id, 'end']]);
    // pipe support post: the beam sits on the post top, nothing else frames there
    const post = member(start(), { profile: 'HEB160', start: [0, 0, 0], end: [0, 0, 7700], role: 'column' });
    const cap = member(post.doc, { profile: 'IPE160', start: [-400, 0, 7800], end: [400, 0, 7800] });
    expectRefusal(cap.doc, 'add_assembly_connections', {}, 'SCN_KIND_UNSUITABLE', 'kind');
  });

  it('leaves collinear beams ending on a column head to the cap plate: no splice there, a splice away from columns and a forced one stay', () => {
    // sugar factory diffuser grillage: HEA600 segments meeting on the HEB400 heads, a secondary framing in mid-span
    const column = member(start(), { profile: 'HEB400', start: [6200, 3175, 0], end: [6200, 3175, 5000], role: 'column' });
    const a = member(column.doc, { profile: 'HEA600', start: [6200, 600, 5000], end: [6200, 3175, 5000] });
    const b = member(a.doc, { profile: 'HEA600', start: [6200, 3175, 5000], end: [6200, 5750, 5000] });
    const secondary = member(b.doc, { profile: 'IPE300', start: [6350, 4500, 5000], end: [9000, 4500, 5000] });
    const made = ok(secondary.doc, 'add_assembly_connections', {}).data as Made;
    expect(made.connections.map((row) => [row.kind, row.memberId])).toEqual([['shear_clip', secondary.id]]);
    expect(made.skipped).toEqual(
      expect.arrayContaining([
        { memberId: a.id, end: 'end', reason: expect.stringContaining('column head') },
        { memberId: b.id, end: 'start', reason: expect.stringContaining('column head') },
      ]),
    );
    const forced = ok(secondary.doc, 'add_assembly_connections', { memberIds: [a.id, b.id], kind: 'splice' }).data as Made;
    expect(forced.connections.map((row) => row.kind)).toEqual(['splice']);
    // the column stops 1 m short: the same beams are spliced
    const low = member(start(), { profile: 'HEB400', start: [6200, 3175, 0], end: [6200, 3175, 4000], role: 'column' });
    const c = member(low.doc, { profile: 'HEA600', start: [6200, 600, 5000], end: [6200, 3175, 5000] });
    const d = member(c.doc, { profile: 'HEA600', start: [6200, 3175, 5000], end: [6200, 5750, 5000] });
    expect((ok(d.doc, 'add_assembly_connections', {}).data as Made).connections.map((row) => row.kind)).toEqual(['splice']);
  });

  it('decides a column-head joint the same in either creation order, and keeps column splices, hanger clips and side-framing splices', () => {
    type Spec = Record<string, unknown>;
    const build = (specs: readonly Spec[]): { doc: CadDocument; ids: string[] } =>
      specs.reduce<{ doc: CadDocument; ids: string[] }>(
        (acc, spec) => {
          const next = member(acc.doc, spec);
          return { doc: next.doc, ids: [...acc.ids, next.id] };
        },
        { doc: start(), ids: [] },
      );
    const kinds = (specs: readonly Spec[]): string[] =>
      (ok(build(specs).doc, 'add_assembly_connections', {}).data as Made).connections.map((row) => row.kind ?? '');
    // HEB400 head 100 mm off the HEA600 joint, at the beam underside: bearing whichever beam comes first
    const head: Spec = { profile: 'HEB400', start: [0, 0, 0], end: [0, 0, 4705], role: 'column' };
    const a: Spec = { profile: 'HEA600', start: [0, -3000, 5000], end: [0, -100, 5000] };
    const b: Spec = { profile: 'HEA600', start: [0, -100, 5000], end: [0, 3000, 5000] };
    const secondary: Spec = { profile: 'IPE300', start: [150, 1500, 5000], end: [3000, 1500, 5000] };
    expect(kinds([head, a, b, secondary])).toEqual(['shear_clip']);
    expect(kinds([head, b, a, secondary])).toEqual(['shear_clip']);
    // stacked columns: one splice, in either order
    const lower: Spec = { profile: 'HEB300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' };
    const upper: Spec = { profile: 'HEB300', start: [0, 0, 4000], end: [0, 0, 8000], role: 'column' };
    for (const order of [
      [lower, upper],
      [upper, lower],
    ]) {
      const made = ok(build(order).doc, 'add_assembly_connections', {}).data as Made;
      expect(made.connections.map((row) => row.kind)).toEqual(['splice']);
      expect(made.skipped).toEqual([]);
    }
    // a hanger (not a column) from the underside of a beam keeps its clip
    expect(
      kinds([
        { profile: 'IPE400', start: [-3000, 0, 5000], end: [3000, 0, 5000] },
        { profile: 'HEB160', start: [0, 0, 2000], end: [0, 0, 4800], role: 'bracket' },
      ]),
    ).toEqual(['shear_clip']);
    // beams on both sides of a column that runs on to top of steel: each frames into the column, no splice
    const tall: Spec = { profile: 'HEB400', start: [0, 0, 0], end: [0, 0, 5295], role: 'column' };
    const sides = build([tall, { ...a, end: [0, 0, 5000] }, { ...b, start: [0, 0, 5000] }]);
    const framed = ok(sides.doc, 'add_assembly_connections', {}).data as Made;
    expect(framed.connections.map((row) => [row.kind, row.memberId, row.supportId])).toEqual([
      ['shear_clip', sides.ids[1], sides.ids[0]],
      ['shear_clip', sides.ids[2], sides.ids[0]],
    ]);
    // supportIds without the column: the rule does not redirect to it and keeps the splice
    const onlyBeams = ok(sides.doc, 'add_assembly_connections', { supportIds: [sides.ids[1] ?? '', sides.ids[2] ?? ''] }).data as Made;
    expect(onlyBeams.connections.map((row) => row.kind)).toEqual(['splice']);
  });

  it('replaces the record of an end, lists unsuitable nodes and refuses when none suits', () => {
    const { doc, beam } = columnAndBeam();
    const first = apply(doc, 'add_assembly_connections', { memberIds: [beam] });
    const second = ok(first, 'add_assembly_connections', { memberIds: [beam], kind: 'fin_plate' });
    expect(Object.keys(getSteelConnections(second.document).connections)).toEqual(Object.keys(getSteelConnections(first).connections));
    expect(Object.values(getSteelConnections(second.document).connections)[0]?.kind).toBe('fin_plate');
    expectRefusal(doc, 'add_assembly_connections', { memberIds: [beam], kind: 'splice' }, 'SCN_KIND_UNSUITABLE', 'kind');
    expectRefusal(doc, 'add_assembly_connections', { memberIds: ['nope'] }, 'SCN_MEMBER_UNKNOWN');
    expectRefusal(doc, 'add_assembly_connections', { memberIds: [beam], toleranceMm: 1 }, 'SCN_NO_NODE');
    expectRefusal(start(), 'add_assembly_connections', {}, 'SCN_NO_MEMBER');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'add_assembly_connections', {}, 'SCN_UNITS_UNSUPPORTED');
  });

  it('joins quantity_takeoff and steel_connection_takeoff, and drops records of a deleted member', () => {
    const { doc, beam } = columnAndBeam();
    const made = apply(doc, 'add_assembly_connections', { memberIds: [beam] });
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(made, 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key === 'steelConnection.shear_clip.ea')?.quantity).toBe(1);
    expect(lines.find((line) => line.key === 'steelConnection.bolt M20.ea')?.quantity).toBe(6);
    expect(lines.find((line) => line.key === 'steelConnection.shear_clip.kg')?.quantity).toBeGreaterThan(0);
    const takeoff = data<Made>(made, 'steel_connection_takeoff', {});
    expect(takeoff.totals).toMatchObject({ count: 1, bolts: 6, byKind: { shear_clip: 1 } });
    expect(data<Made>(made, 'steel_connection_takeoff', { kinds: ['splice'] }).connections).toEqual([]);
    expectRefusal(made, 'steel_connection_takeoff', { ids: ['nope'] }, 'SCN_CONNECTION_UNKNOWN');
    expectRefusal(apply(made, 'set_units', { units: 'm' }), 'steel_connection_takeoff', {}, 'SCN_UNITS_UNSUPPORTED');
    const deleted = apply(made, 'delete_building_element', { elementIds: [beam] });
    expect(Object.keys(getSteelConnections(deleted).connections)).toEqual([]);
  });

  it('validates the stored slices (assembly and frame records)', () => {
    const { doc, beam } = columnAndBeam();
    const slice = getSteelConnections(apply(doc, 'add_assembly_connections', { memberIds: [beam] }));
    const frame = getSteelConnections(apply(doc, 'connect_members', { memberIds: [beam] }));
    expect(steelConnectionsErrors(slice)).toEqual([]);
    expect(steelConnectionsErrors(frame)).toEqual([]);
    expect(steelConnectionsErrors(undefined)).toEqual([]);
    expect(steelConnectionsErrors({ version: 1, connections: {}, order: ['x'] }).length).toBeGreaterThan(0);
    const [id] = slice.order;
    const stored = slice.connections[id as string];
    expect(steelConnectionsErrors({ ...slice, connections: { [id as string]: { ...stored, kind: 'frame' } } }).join(' ')).toContain(
      'frameType',
    );
  });
});

describe('split_member', () => {
  it('splits at distances: the original keeps its id and the first piece, new pieces continue it', () => {
    const { doc, id } = member(start(), { profile: 'IPE300', start: [0, 0, 3000], end: [6000, 0, 3000], endJoint: 'rigid' });
    const result = ok(doc, 'split_member', { memberId: id, at: [2000, 4000] });
    const pieces = (result.data as { pieces: string[] }).pieces;
    expect(pieces).toHaveLength(3);
    const lines = pieces.map((piece) => {
      const element = result.document.building?.elements[piece];
      return element?.category === 'member' ? [element.start[0], element.end[0], element.endJoint ?? 'pinned'] : [];
    });
    expect(lines).toEqual([
      [0, 2000, 'pinned'],
      [2000, 4000, 'pinned'],
      [4000, 6000, 'rigid'],
    ]);
    expect(result.affected).toEqual(pieces);
  });

  it('splits at nodes where another member ends on the axis, and moves connection records of the old end to the last piece', () => {
    const girder = member(start(), { profile: 'IPE400', start: [0, 0, 3800], end: [6000, 0, 3800] });
    const post = member(girder.doc, { profile: 'IPE200', start: [3000, 0, 0], end: [3000, 0, 3600], role: 'column' });
    const column = member(post.doc, { profile: 'IPE200', start: [6000, 0, 0], end: [6000, 0, 3800], role: 'column' });
    const connected = apply(column.doc, 'connect_members', { memberIds: [girder.id], toleranceMm: 10 });
    expect(Object.values(getSteelConnections(connected).connections).map((record) => [record.memberId, record.end])).toEqual([
      [girder.id, 'end'],
    ]);
    const result = ok(connected, 'split_member', { memberId: girder.id, atNodes: true });
    expect((result.data as { cutsMm: number[] }).cutsMm).toEqual([3000]);
    const [first, second] = (result.data as { pieces: string[] }).pieces as [string, string];
    const records = Object.values(getSteelConnections(result.document).connections);
    expect(records.map((record) => [record.memberId, record.end])).toEqual([[second, 'end']]);
    expect(first).toBe(girder.id);
  });

  it('refuses unknown members, no valid split point and a non-mm document', () => {
    const { doc, id } = member(start(), { profile: 'IPE300', start: [0, 0, 3000], end: [6000, 0, 3000] });
    expectRefusal(doc, 'split_member', { memberId: 'nope', at: [1] }, 'SCN_MEMBER_UNKNOWN', 'memberId');
    expectRefusal(doc, 'split_member', { memberId: id, at: [0, 6000, 9000] }, 'SCN_SPLIT_INVALID', 'at');
    expectRefusal(doc, 'split_member', { memberId: id }, 'SCN_SPLIT_INVALID');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'split_member', { memberId: id, at: [100] }, 'SCN_UNITS_UNSUPPORTED');
  });
});
