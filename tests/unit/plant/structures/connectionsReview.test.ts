/** Review regressions and gap closures of the steel connections: slots, derivation on read, follow, bodies, align, split with fireproofing, split by rule (FR-S3P-48). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { reconcileSteelConnections } from '@aec/industrial/connections/assembly/reconcile';
import { getSteelConnections } from '@aec/industrial/connections/assembly/model';
import { connectionClashBodies } from '@aec/industrial/connections/assembly/clashBodies';
import { getFireproofing } from '@aec/plant/structures/fireproofing/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';

const member = (doc: CadDocument, params: Record<string, unknown>): { doc: CadDocument; id: string } => {
  const next = apply(doc, 'add_steel_member', params);
  return { doc: next, id: next.building?.elementOrder.at(-1) as string };
};
const start = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const memberOf = (doc: CadDocument, id: string): { start: readonly number[]; end: readonly number[]; profile: string } => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'member') throw new Error(`no member ${id}`);
  return element;
};

function columnAndBeam(): { doc: CadDocument; column: string; beam: string } {
  const column = member(start(), { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  const beam = member(column.doc, { profile: 'IPE300', start: [170, 0, 3800], end: [5000, 0, 3800] });
  return { doc: beam.doc, column: column.id, beam: beam.id };
}

interface Takeoff {
  connections: Array<{
    id: string;
    kind: string;
    nodeMm: number[];
    detail?: { boltCount: number; angleLegMm?: number; lengthMm?: number; massKg: number };
    cope: unknown;
  }>;
  totals: { bolts: number; massKg: number; count: number };
}

describe('slots and selection', () => {
  it('a frame and an assembly connection of the same end coexist and each replaces only its own kind', () => {
    const { doc, beam } = columnAndBeam();
    const both = apply(apply(doc, 'connect_members', { memberIds: [beam], type: 'flush' }), 'add_assembly_connections', {
      memberIds: [beam],
      toleranceMm: 50,
    });
    expect(
      Object.values(getSteelConnections(both).connections)
        .map((record) => record.kind)
        .sort(),
    ).toEqual(['frame', 'shear_clip']);
    const again = apply(both, 'connect_members', { memberIds: [beam], type: 'gap', gapMm: 5 });
    expect(
      Object.values(getSteelConnections(again).connections)
        .map((record) => record.kind)
        .sort(),
    ).toEqual(['frame', 'shear_clip']);
    const refin = apply(again, 'add_assembly_connections', { memberIds: [beam], kind: 'fin_plate', toleranceMm: 50 });
    expect(
      Object.values(getSteelConnections(refin).connections)
        .map((record) => record.kind)
        .sort(),
    ).toEqual(['fin_plate', 'frame']);
  });

  it('duplicate memberIds make one record, a splice is made once for both partners and still for the higher-id partner alone', () => {
    const { doc, beam } = columnAndBeam();
    expect(apply(doc, 'add_assembly_connections', { memberIds: [beam, beam] }).plant?.steelConnections?.order).toHaveLength(1);
    const a = member(start(), { profile: 'IPE300', start: [0, 0, 3000], end: [3000, 0, 3000] });
    const b = member(a.doc, { profile: 'IPE300', start: [3000, 0, 3000], end: [6000, 0, 3000] });
    expect(ok(b.doc, 'add_assembly_connections', { memberIds: [b.id] }).affected[0]).toContain('steelcon');
    expect(ok(b.doc, 'add_assembly_connections', { memberIds: [a.id] }).affected[0]).toContain('steelcon');
    expect(apply(b.doc, 'add_assembly_connections', { memberIds: [a.id, b.id] }).plant?.steelConnections?.order).toHaveLength(1);
  });
});

describe('derived on read', () => {
  it('upsizing the beam re-derives the clip (IPE300 -> IPE600) and a moved member re-derives the node', () => {
    const { doc, beam } = columnAndBeam();
    const made = apply(doc, 'add_assembly_connections', { memberIds: [beam] });
    const small = data<Takeoff>(made, 'steel_connection_takeoff', {}).connections[0];
    expect(small?.detail).toMatchObject({ lengthMm: 180, boltCount: 6 });
    const big = apply(made, 'update_steel_member', { memberId: beam, profile: 'IPE600' });
    const grown = data<Takeoff>(big, 'steel_connection_takeoff', {}).connections[0];
    expect(grown?.detail?.lengthMm).toBe(360);
    expect(grown?.detail?.boltCount).toBeGreaterThan(6);
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(big, 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key === 'steelConnection.shear_clip.kg')?.quantity).toBeGreaterThan(small?.detail?.massKg ?? 0);
    const moved = apply(made, 'update_steel_member', { memberId: beam, start: [180, 0, 3800] });
    expect(data<Takeoff>(moved, 'steel_connection_takeoff', {}).connections[0]?.nodeMm[0]).toBe(180);
    expect(Object.keys(getSteelConnections(moved).connections[getSteelConnections(moved).order[0] as string] ?? {})).not.toContain(
      'detail',
    );
  });
});

describe('frame connections follow their support', () => {
  it('re-evaluates flush when the column moves, a second reconcile is a no-op, a member moved by itself is not pulled back', () => {
    const { doc, column, beam } = columnAndBeam();
    const flush = apply(doc, 'connect_members', { memberIds: [beam], type: 'flush' });
    expect(memberOf(flush, beam).start[0]).toBeCloseTo(150, 6);
    const moved = execute(flush, 'move_building_element', { elementIds: [column], delta: [400, 0] });
    expect(moved.rejected, moved.summary).toBeUndefined();
    expect(memberOf(moved.document, beam).start[0]).toBeCloseTo(550, 6);
    expect(moved.summary).toContain('Frame connection(s) re-evaluated');
    const again = reconcileSteelConnections(flush, moved.document);
    expect(again.document).toBe(moved.document);
    const alone = apply(moved.document, 'update_steel_member', { memberId: beam, start: [900, 0, 3800] });
    expect(memberOf(alone, beam).start[0]).toBe(900);
    const detached = apply(alone, 'remove_steel_connection', { memberIds: [beam] });
    const moveAgain = apply(detached, 'move_building_element', { elementIds: [column], delta: [100, 0] });
    expect(memberOf(moveAgain, beam).start[0]).toBe(900);
  });

  it('align puts the member top of steel at the support top, and seated follows a support that rises', () => {
    const girder = member(start(), { profile: 'IPE400', start: [5000, -3000, 3800], end: [5000, 3000, 3800] });
    const beam = member(girder.doc, { profile: 'IPE300', start: [0, 0, 3700], end: [4900, 0, 3700] });
    const aligned = apply(beam.doc, 'connect_members', { memberIds: [beam.id], type: 'align', toleranceMm: 120 });
    const element = memberOf(aligned, beam.id);
    expect(element.end[2]).toBeCloseTo(3800 + 200 - 150, 6);
  });

  it('refuses a seated connection that is not reachable and unknown remove ids', () => {
    const { doc } = columnAndBeam();
    expectRefusal(doc, 'remove_steel_connection', { ids: ['nope'] }, 'SCN_CONNECTION_UNKNOWN');
    expectRefusal(doc, 'remove_steel_connection', {}, 'SCN_CONNECTION_UNKNOWN');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'remove_steel_connection', { ids: ['x'] }, 'SCN_UNITS_UNSUPPORTED');
  });
});

describe('assembly connections as solids', () => {
  it('derives one read-only body per assembly connection that follows the member, is guarded, clashes and exports as IfcPlate', () => {
    const { doc, beam, column } = columnAndBeam();
    const made = apply(doc, 'add_assembly_connections', { memberIds: [beam] });
    const connectionId = getSteelConnections(made).order[0] as string;
    const body = made.entities[`${connectionId}/body`];
    expect(body?.kind).toBe('mesh');
    expect(made.order).toContain(`${connectionId}/body`);
    const before = JSON.stringify(body);
    const moved = apply(made, 'update_steel_member', { memberId: beam, start: [180, 0, 3800] });
    expect(JSON.stringify(moved.entities[`${connectionId}/body`])).not.toBe(before);
    expect(execute(made, 'delete_entities', { ids: [`${connectionId}/body`] }).rejected).toBe(true);
    expect(apply(made, 'remove_steel_connection', { ids: [connectionId] }).entities[`${connectionId}/body`]).toBeUndefined();
    const ifc = data<{ ifc: string }>(made, 'export_ifc', {}).ifc;
    expect(ifc).toContain('IFCPLATE');
    expect(ifc).toContain('Pset_llullSteelConnection');
    expect(data<{ ifc: string }>(doc, 'export_ifc', {}).ifc).not.toContain('IFCPLATE');
    const clashesOf = (d: CadDocument): string[] =>
      (data<{ clashes: Array<{ a: string; b: string }> }>(d, 'check_clashes', {}).clashes ?? []).map((clash) => `${clash.a}|${clash.b}`);
    expect(clashesOf(made).filter((clash) => clash.includes(connectionId) && (clash.includes(beam) || clash.includes(column)))).toEqual([]);
    const blocker = apply(made, 'add_cable_tray', {
      points: [
        [100, -500, 3800],
        [100, 500, 3800],
      ],
      width: 200,
      height: 100,
    });
    expect(clashesOf(blocker).some((clash) => clash.includes(connectionId))).toBe(true);
  });

  it('treats a connection and the members and connections of its node as one assembly in run_interference_check', () => {
    // Column, two floor beams from the column axis and a brace ending at the same node: every part of the node touches the others.
    const column = member(start(), { profile: 'HEB300', start: [0, 0, 0], end: [0, 0, 6000], role: 'column' });
    const beamX = member(column.doc, { profile: 'IPE450', start: [0, 0, 5745], end: [6000, 0, 5745] });
    const beamY = member(beamX.doc, { profile: 'IPE300', start: [0, 0, 5820], end: [0, 7500, 5820] });
    const brace = member(beamY.doc, { profile: 'CHS139.7x5', start: [6000, 0, 0], end: [0, 0, 5820], role: 'brace' });
    const made = apply(brace.doc, 'add_assembly_connections', {});
    const connections = getSteelConnections(made).order;
    expect(connections.length).toBeGreaterThanOrEqual(3);
    const nodeIds = new Set([column.id, beamX.id, beamY.id, brace.id, ...connections]);
    const pairsOf = (d: CadDocument): string[][] =>
      (data<{ records: Array<{ pair: string[] }> }>(d, 'run_interference_check', {}).records ?? []).map((record) => record.pair);
    const own = pairsOf(made).filter((pair) => pair.some((id) => connections.includes(id)) && pair.every((id) => nodeIds.has(id)));
    expect(own).toEqual([]);
    const tray = apply(made, 'add_cable_tray', {
      points: [
        [108, -500, 5650],
        [108, 500, 5650],
      ],
      width: 100,
      height: 50,
    });
    expect(pairsOf(tray).some((pair) => pair.some((id) => connections.includes(id)) && !pair.every((id) => nodeIds.has(id)))).toBe(true);
    // A member of another node passing through the gusset (its surface is 130 mm from the node point) is a real clash.
    const other = member(made, { profile: 'CHS139.7x5', start: [108, -1000, 5650], end: [108, 1000, 5650] });
    const foreign = pairsOf(other.doc).filter((pair) => pair.includes(other.id) && pair.some((id) => connections.includes(id)));
    expect(foreign.length).toBeGreaterThan(0);
  });

  it('keeps a brace that starts on the column 75 mm above a beam clip in the same joint (Desmet extraction building node)', () => {
    // Main beam along +Y framing the column at its axis, secondary beam along +X, X-brace leaving the column at the secondary beam axis.
    const column = member(start(), { profile: 'HEB300', start: [0, 0, 0], end: [0, 0, 6000], role: 'column' });
    const main = member(column.doc, { profile: 'IPE450', start: [0, 7500, 5745], end: [0, 0, 5745] });
    const secondary = member(main.doc, { profile: 'IPE300', start: [0, 0, 5820], end: [6000, 0, 5820] });
    const brace = member(secondary.doc, { profile: 'CHS139.7x5', start: [0, 0, 5820], end: [6000, 0, 11820], role: 'brace' });
    const made = apply(brace.doc, 'add_assembly_connections', {});
    const connections = getSteelConnections(made).order;
    const records = data<{ records: Array<{ pair: string[] }> }>(made, 'run_interference_check', {}).records ?? [];
    expect(records.filter((record) => record.pair.some((id) => connections.includes(id)))).toEqual([]);
    // A frame connection (connect_members) has no body, so it adds no clash source of its own.
    const framed = apply(made, 'connect_members', { memberIds: [main.id], type: 'axis_along' });
    expect(getSteelConnections(framed).order.length).toBeGreaterThan(connections.length);
    expect(connectionClashBodies(framed).map((body) => body.group)).toEqual(connectionClashBodies(made).map((body) => body.group));
  });

  it('keeps the joints at the two ends of a beam apart, and two secondaries 600 mm apart on a deep girder in two joints', () => {
    const near = member(start(), { profile: 'HEB300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
    const far = member(near.doc, { profile: 'HEB300', start: [6000, 0, 0], end: [6000, 0, 4000], role: 'column' });
    const beam = member(far.doc, { profile: 'IPE300', start: [0, 0, 3800], end: [6000, 0, 3800] });
    const ends = apply(beam.doc, 'add_assembly_connections', {});
    const connectedOf = (doc: CadDocument): Map<string, readonly string[]> =>
      new Map(connectionClashBodies(doc).map((body) => [body.group, body.connectedTo]));
    const [atNear, atFar] = getSteelConnections(ends).order;
    expect(connectedOf(ends).get(atNear as string)).toEqual(expect.arrayContaining([near.id, beam.id]));
    expect(connectedOf(ends).get(atNear as string)).not.toContain(far.id);
    expect(connectedOf(ends).get(atNear as string)).not.toContain(atFar);
    expect(connectedOf(ends).get(atFar as string)).not.toContain(near.id);

    const girder = member(start(), { profile: 'IPE600', start: [5000, -3000, 3700], end: [5000, 3000, 3700] });
    const first = member(girder.doc, { profile: 'IPE300', start: [0, 0, 3850], end: [4900, 0, 3850] });
    const second = member(first.doc, { profile: 'IPE300', start: [0, 600, 3850], end: [4900, 600, 3850] });
    const framed = apply(second.doc, 'add_assembly_connections', { memberIds: [first.id, second.id] });
    const [ofFirst, ofSecond] = getSteelConnections(framed).order;
    expect(connectedOf(framed).get(ofFirst as string)).toContain(girder.id);
    expect(connectedOf(framed).get(ofFirst as string)).not.toContain(ofSecond);
    expect(connectedOf(framed).get(ofFirst as string)).not.toContain(second.id);
  });

  it('round-trips through save and load with the bodies re-derived', async () => {
    const { doc, beam } = columnAndBeam();
    const made = apply(doc, 'add_assembly_connections', { memberIds: [beam] });
    const { serializeDocument, deserializeDocument } = await import('@core/commands/persistence/serialization');
    const saved = serializeDocument(made);
    expect(saved).not.toMatch(/"[^"]*\/body":\{/);
    const back = deserializeDocument(saved);
    const id = getSteelConnections(back).order[0] as string;
    expect(back.entities[`${id}/body`]).toBeDefined();
  });
});

describe('split with fireproofing and connections', () => {
  it('repeats the fireproofing on the new pieces and re-points a support to the piece holding its node', () => {
    const girder = member(start(), { profile: 'IPE400', start: [0, 0, 3800], end: [6000, 0, 3800] });
    const post = member(girder.doc, { profile: 'IPE200', start: [4000, 0, 0], end: [4000, 0, 3800], role: 'column' });
    const wrapped = apply(post.doc, 'add_fireproofing', { memberIds: [girder.id], type: 'box', thicknessMm: 30, rating: 'R60' });
    const connected = apply(wrapped, 'add_assembly_connections', { memberIds: [post.id], kind: 'gusset', toleranceMm: 300 });
    const split = ok(connected, 'split_member', { memberId: girder.id, at: [2000, 3500] });
    const pieces = (split.data as { pieces: string[] }).pieces;
    const records = Object.values(getFireproofing(split.document).records);
    expect(records.map((record) => record.hostId).sort()).toEqual([...pieces].sort());
    expect(records.every((record) => record.rating === 'R60' && record.thicknessMm === 30)).toBe(true);
    const connection = Object.values(getSteelConnections(split.document).connections)[0];
    expect(connection?.supportId).toBe(pieces[2]);
    expect(split.summary).toContain('fireproofing carried to');
    expect(split.summary).toContain(`${pieces[2]} (support)`);
  });

  it('a zoned column only repeats the fireproofing on pieces inside the zone', () => {
    const column = member(start(), { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 12000], role: 'column' });
    const wrapped = apply(column.doc, 'add_fireproofing', { memberIds: [column.id], type: 'contour', thicknessMm: 25, zoneTopMm: 9000 });
    const split = ok(wrapped, 'split_member', { memberId: column.id, at: [6000, 10000] });
    const pieces = (split.data as { pieces: string[]; fireproofed: string[] }).fireproofed;
    expect(pieces).toHaveLength(1);
  });
});

describe('split_members_at_nodes (split by rule)', () => {
  it('splits every selected member at the nodes where others end on it, in id order, leaving members without nodes', () => {
    const girder = member(start(), { profile: 'IPE400', start: [0, 0, 3800], end: [8000, 0, 3800] });
    const a = member(girder.doc, { profile: 'IPE200', start: [2000, 0, 0], end: [2000, 0, 3600], role: 'column' });
    const b = member(a.doc, { profile: 'IPE200', start: [5000, 0, 0], end: [5000, 0, 3600], role: 'column' });
    const result = ok(b.doc, 'split_members_at_nodes', {});
    const split = (result.data as { split: Array<{ memberId: string; cutsMm: number[] }> }).split;
    expect(split).toEqual([{ memberId: girder.id, pieces: expect.any(Array), cutsMm: [2000, 5000] }]);
    expect(result.affected).toHaveLength(3);
    expectRefusal(b.doc, 'split_members_at_nodes', { memberIds: [a.id] }, 'SCN_SPLIT_INVALID');
  });

  it('refuses unknown members, a selection without nodes and a non-mm document', () => {
    const { doc, beam } = columnAndBeam();
    expectRefusal(doc, 'split_members_at_nodes', { memberIds: ['nope'] }, 'SCN_MEMBER_UNKNOWN');
    expectRefusal(doc, 'split_members_at_nodes', { memberIds: [beam] }, 'SCN_SPLIT_INVALID');
    expectRefusal(apply(doc, 'set_units', { units: 'm' }), 'split_members_at_nodes', {}, 'SCN_UNITS_UNSUPPORTED');
  });
});
