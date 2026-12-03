/** Built-up (plate) sections WI<h>x<b>x<tw>x<tf> and CAN<D>x<t> (S3P-STR-05): properties, members, steel design, takeoff, fireproofing. */
import { describe, expect, it } from 'vitest';
import { execute, listCommands } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { findProfile, profileOutline, sectionProperties } from '@aec/steel/profiles';
import { apply, data } from '../../helpers/commandAssertions';
import { expectNoOp } from '../../helpers/expectNoOp';
import { check, rowOf } from './steelFixtures';
import { memberFullBox } from '@aec/industrial/clash/clashBoxes';

describe('built-up section designations', () => {
  it('derives a welded I from its plates: area, mass, perimeter and section properties like a rolled I of the same plates', () => {
    const welded = findProfile('WI800x300x10x20');
    expect(welded).toMatchObject({ family: 'WI', shape: 'I', h: 800, b: 300, tw: 10, tf: 20, name: 'WI800x300x10x20' });
    expect(welded?.area).toBeCloseTo(2 * 300 * 20 + 760 * 10, 6);
    expect(welded?.massPerMetre).toBeCloseTo((2 * 300 * 20 + 760 * 10) * 0.00785, 6);
    expect(welded?.perimeter).toBeCloseTo(2 * 800 + 4 * 300 - 20, 6);
    const properties = sectionProperties(welded as NonNullable<typeof welded>);
    expect(properties.inertia).toBeCloseTo((300 * 800 ** 3 - 290 * 760 ** 3) / 12, -3);
    expect(properties.minorInertia).toBeGreaterThan(0);
    expect(profileOutline(welded as NonNullable<typeof welded>).outer.length).toBeGreaterThan(8);
    expect(findProfile(' wi 800 X 300 x10x20 ')).toBe(welded);
  });

  it('derives a can tube from its wall and refuses impossible plates', () => {
    const can = findProfile('CAN600x12');
    expect(can).toMatchObject({ family: 'CAN', shape: 'CHS', h: 600, tw: 12 });
    expect(can?.area).toBeCloseTo((Math.PI / 4) * (600 * 600 - 576 * 576), 6);
    for (const bad of [
      'WI800x300x10',
      'WI20x300x10x20',
      'WI800x300x400x20',
      'WI0x300x10x20',
      'WI9000x300x10x20',
      'CAN600x300',
      'CAN0x1',
      'WI800x300x10x20x1',
    ])
      expect(findProfile(bad), bad).toBeUndefined();
  });
});

describe('built-up members in the model', () => {
  const doc = (): ReturnType<typeof createEmptyDocument> => {
    let next = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    next = apply(next, 'add_steel_member', { profile: 'WI800x300x10x20', start: [0, 0, 4000], end: [12000, 0, 4000] });
    return apply(next, 'add_steel_member', { profile: 'CAN600x12', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
  };

  it('adds members, reports their mass, lists them in the takeoff and the steel design check analyses them', () => {
    const made = doc();
    const beam = made.building?.elementOrder[0] as string;
    const element = made.building?.elements[beam];
    expect(element?.category === 'member' ? element.profile : '').toBe('WI800x300x10x20');
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(made, 'quantity_takeoff', {}).lines;
    expect(lines.find((line) => line.key.startsWith('member.WI800x300x10x20.kg'))?.quantity).toBeCloseTo(
      12 * (2 * 300 * 20 + 760 * 10) * 0.00785,
      1,
    );
    const checked = check(made);
    expect(checked.members.length).toBeGreaterThanOrEqual(2);
    const row = rowOf(checked, element?.category === 'member' ? element.mark : '');
    expect(row.profile).toBe('WI800x300x10x20');
  });

  it('refuses an invalid built-up designation like an unknown profile, and accepts it in update_steel_member and fireproofing rules', () => {
    const made = doc();
    const refused = execute(made, 'add_steel_member', { profile: 'WI100x300x10x80', start: [0, 5000, 0], end: [3000, 5000, 0] });
    expectNoOp(refused, made, 'unknown steel profile');
    const beam = made.building?.elementOrder[0] as string;
    const changed = apply(made, 'update_steel_member', { memberId: beam, profile: 'WI900x300x10x25' });
    const element = changed.building?.elements[beam];
    expect(element?.category === 'member' ? element.profile : '').toBe('WI900x300x10x25');
    const wrapped = apply(made, 'add_fireproofing', { rule: { profileFamily: 'WI' }, type: 'box', thicknessMm: 40 });
    expect(Object.keys(wrapped.plant?.fireproofing?.records ?? {})).toHaveLength(1);
  });
});

describe('tapered built-up sections (WIT / CONE)', () => {
  const meshVolume = (positions: readonly number[], indices: readonly number[]): number => {
    let volume = 0;
    for (let k = 0; k < indices.length; k += 3) {
      const [a, b, c] = [indices[k], indices[k + 1], indices[k + 2]].map((index) => (index as number) * 3) as [number, number, number];
      const p = (i: number): number[] => [positions[i] as number, positions[i + 1] as number, positions[i + 2] as number];
      const [pa, pb, pc] = [p(a), p(b), p(c)] as [number[], number[], number[]];
      volume +=
        (pa[0]! * (pb[1]! * pc[2]! - pb[2]! * pc[1]!) -
          pa[1]! * (pb[0]! * pc[2]! - pb[2]! * pc[0]!) +
          pa[2]! * (pb[0]! * pc[1]! - pb[1]! * pc[0]!)) /
        6;
    }
    return Math.abs(volume);
  };

  it('parses end sections and carries the mean section: exact area, mass and perimeter of a linear taper; invalid ends are unknown', () => {
    const tapered = findProfile('WIT600-900x300x10x20');
    expect(tapered?.taper?.start.h).toBe(600);
    expect(tapered?.taper?.end.h).toBe(900);
    expect(tapered?.area).toBeCloseTo((2 * 300 * 20 + 560 * 10 + (2 * 300 * 20 + 860 * 10)) / 2, 6);
    expect(tapered?.massPerMetre).toBeCloseTo((tapered?.area ?? 0) * 0.00785, 6);
    expect(findProfile('wit 600 - 900 x300x10x20')).toBe(tapered);
    const cone = findProfile('CONE600-300x12');
    expect(cone?.taper?.end.h).toBe(300);
    for (const bad of [
      'WIT600-600x300x10x20',
      'WIT600-30x300x10x20',
      'WIT600-900x300x10',
      'CONE600-600x12',
      'CONE600-300x400',
      'WIT600-900x300x10x20x1',
    ])
      expect(findProfile(bad), bad).toBeUndefined();
  });

  it('lofts the member mesh between the end sections: the mesh volume equals mean area x length (the closed form)', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'WIT600-900x300x10x20', start: [0, 0, 3000], end: [8000, 0, 3000] });
    doc = apply(doc, 'add_steel_member', { profile: 'CONE600-300x12', start: [0, 5000, 0], end: [0, 5000, 4000], role: 'column' });
    const entityOf = (member: string): { positions: number[]; indices: number[] } => {
      const element = doc.building?.elements[member];
      const id = element?.entityIds[0] as string;
      return (doc.entities[id] as unknown as { mesh: { positions: number[]; indices: number[] } }).mesh;
    };
    const beam = doc.building?.elementOrder[0] as string;
    const column = doc.building?.elementOrder[1] as string;
    const beamMesh = entityOf(beam);
    expect(meshVolume(beamMesh.positions, beamMesh.indices)).toBeCloseTo(
      ((2 * 300 * 20 + 560 * 10 + (2 * 300 * 20 + 860 * 10)) / 2) * 8000,
      -2,
    );
    const coneMesh = entityOf(column);
    const area = (d: number): number => (Math.PI / 4) * (d * d - (d - 24) * (d - 24));
    expect(meshVolume(coneMesh.positions, coneMesh.indices)).toBeGreaterThan(((area(600) + area(300)) / 2) * 4000 * 0.97);
    expect(meshVolume(coneMesh.positions, coneMesh.indices)).toBeLessThan(((area(600) + area(300)) / 2) * 4000 * 1.001);
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(doc, 'quantity_takeoff', {}).lines;
    const mass = lines.find((line) => line.key.startsWith('member.WIT600-900x300x10x20.kg'))?.quantity;
    expect(mass).toBeCloseTo(8 * ((2 * 300 * 20 + 560 * 10 + (2 * 300 * 20 + 860 * 10)) / 2) * 0.00785, 1);
  });

  it('refuses the steel design with a stable code, exports IfcExtrudedAreaSolidTapered and fireproofs with the exact volume', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'WIT600-900x300x10x20', start: [0, 0, 3000], end: [8000, 0, 3000] });
    const beam = doc.building?.elementOrder[0] as string;
    const mark = doc.building?.elements[beam]?.mark as string;
    const row = rowOf(check(doc), mark);
    expect(JSON.stringify(row)).toContain('STL_TAPERED_UNSUPPORTED');
    expect(data<{ ifc: string }>(doc, 'export_ifc', {}).ifc).toContain('IFCEXTRUDEDAREASOLIDTAPERED');
    const wrapped = apply(doc, 'add_fireproofing', { memberIds: [beam], type: 'box', thicknessMm: 50 });
    const volume = data<{ members: Array<{ volumeM3: number }> }>(wrapped, 'fireproofing_takeoff', {}).members[0]?.volumeM3 as number;
    const exact = (h: number): number => ((h + 100) * 400 - (2 * 300 * 20 + (h - 40) * 10)) / 1e6;
    expect(volume).toBeCloseTo(((exact(600) + exact(900)) / 2) * 8, 4);
  });
});

describe('built-up sections end to end: IFC, split, clash box, descriptions (WI, WIT, CAN, CONE)', () => {
  const frame = (): ReturnType<typeof createEmptyDocument> => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'WI800x300x10x20', start: [0, 0, 4000], end: [8000, 0, 4000] });
    doc = apply(doc, 'add_steel_member', { profile: 'CAN600x12', start: [0, 5000, 0], end: [0, 5000, 4000], role: 'column' });
    doc = apply(doc, 'add_steel_member', { profile: 'WIT600-900x300x10x20', start: [0, 10000, 4000], end: [8000, 10000, 4000] });
    return apply(doc, 'add_steel_member', { profile: 'CONE600-300x12', start: [0, 15000, 0], end: [0, 15000, 4000], role: 'column' });
  };

  it('IFC: WI / CAN are parametric profiles (IFCISHAPEPROFILEDEF, IFCCIRCLEHOLLOWPROFILEDEF), WIT / CONE tapered extrusions between the end sections', () => {
    const { ifc } = data<{ ifc: string }>(frame(), 'export_ifc', {});
    expect(ifc).toMatch(/IFCISHAPEPROFILEDEF\(\.AREA\.,'WI800x300x10x20'/);
    expect(ifc).toMatch(/IFCCIRCLEHOLLOWPROFILEDEF\(\.AREA\.,'CAN600x12',#\d+,300\.,12\.\)/);
    expect(ifc.match(/IFCEXTRUDEDAREASOLIDTAPERED/g)).toHaveLength(2);
    expect(ifc).toMatch(/IFCISHAPEPROFILEDEF\(\.AREA\.,'WI900x300x10x20'/);
    expect(ifc).toMatch(/IFCCIRCLEHOLLOWPROFILEDEF\(\.AREA\.,'CAN300x12',#\d+,150\.,12\.\)/);
  });

  it('takeoff: every built-up designation has its own exact mass line (kg = mean area x length x 7850)', () => {
    const lines = data<{ lines: Array<{ key: string; quantity: number }> }>(frame(), 'quantity_takeoff', {}).lines;
    const kg = (prefix: string): number => lines.find((line) => line.key.startsWith(`member.${prefix}.kg`))?.quantity as number;
    const can = (d: number): number => (Math.PI / 4) * (d * d - (d - 24) * (d - 24));
    expect(kg('WI800x300x10x20')).toBeCloseTo(8 * (2 * 300 * 20 + 760 * 10) * 0.00785, 1);
    expect(kg('CAN600x12')).toBeCloseTo(4 * can(600) * 0.00785, 1);
    expect(kg('WIT600-900x300x10x20')).toBeCloseTo(8 * ((2 * 300 * 20 + 560 * 10 + (2 * 300 * 20 + 860 * 10)) / 2) * 0.00785, 1);
    expect(kg('CONE600-300x12')).toBeCloseTo(4 * ((can(600) + can(300)) / 2) * 0.00785, 1);
  });

  it('split_member cuts a tapered member into pieces whose end sections follow the taper, and the mass is conserved', () => {
    const doc = frame();
    const beamId = doc.building?.elementOrder[2] as string;
    const coneId = doc.building?.elementOrder[3] as string;
    const split = apply(apply(doc, 'split_member', { memberId: beamId, at: [4000] }), 'split_member', { memberId: coneId, at: [2000] });
    const profiles = (split.building?.elementOrder ?? []).flatMap((id) => {
      const element = split.building?.elements[id];
      return element?.category === 'member' ? [element.profile] : [];
    });
    expect(profiles).toEqual(expect.arrayContaining(['WIT600-750x300x10x20', 'WIT750-900x300x10x20', 'CONE600-450x12', 'CONE450-300x12']));
    const mass = (document: typeof doc, prefix: string): number =>
      data<{ lines: Array<{ key: string; quantity: number }> }>(document, 'quantity_takeoff', {})
        .lines.filter((line) => line.key.startsWith(`member.${prefix}`) && line.key.endsWith('.kg'))
        .reduce((sum, line) => sum + line.quantity, 0);
    expect(mass(split, 'WIT')).toBeCloseTo(mass(doc, 'WIT'), 1);
    expect(mass(split, 'CONE')).toBeCloseTo(mass(doc, 'CONE'), 1);
  });

  it('the clash box of a tapered member encloses its larger end section; a can encloses its diameter', () => {
    const doc = frame();
    const building = doc.building as NonNullable<typeof doc.building>;
    const box = (index: number): ReturnType<typeof memberFullBox> =>
      memberFullBox(doc, building, building.elements[building.elementOrder[index] as string] as never);
    expect(box(2)?.half.slice(0, 2)).toEqual([150, 450]);
    expect(box(3)?.half.slice(0, 2)).toEqual([300, 300]);
    expect(box(1)?.half.slice(0, 2)).toEqual([300, 300]);
  });

  it('the tool descriptions state the tapered / cone designations (no "constant section" claim)', () => {
    const tool = listCommands().find((command) => command.name === 'add_steel_member');
    const text = JSON.stringify(tool?.paramsSchema);
    expect(text).toContain('WIT<h1>-<h2>x<b>x<tw>x<tf>');
    expect(text).toContain('CONE<D1>-<D2>x<t>');
    expect(text).not.toContain('no tapered webs or cones');
  });
});
