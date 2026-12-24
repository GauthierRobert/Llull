/** export_analysis_model (S3P-M11, FR-S3P-19, TR-S3P-18, VC-S3P-36): the llull-sam-1 text, counts against the model, stable ids, releases, supports and self-weight. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { collectSteelBars, selfWeightPerMetre } from '@aec/industrial/steelDesign/steelMemberBars';
import { analyseSteelStructure } from '@aec/industrial/steelDesign/steelStructureAnalysis';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';

interface Model {
  format: string;
  filename: string;
  text: string;
  sha256: string;
  counts: Record<string, number>;
  nodes: Array<{ id: string; point: number[] }>;
  members: Array<{ id: string; nodes: string[]; section: string; material: string; releases: string; role: string; parent?: string }>;
  supports: Array<{ node: string; member: string; dofs: string }>;
  unconnected: Array<{ member: string; end: string; host: string }>;
  warnings: string[];
}

const exported = (doc: CadDocument, params: Record<string, unknown> = {}): Model => data<Model>(doc, 'export_analysis_model', params);
const ids = (doc: CadDocument, category: string): string[] =>
  Object.values(doc.building?.elements ?? {})
    .filter((element) => element.category === category)
    .map((element) => element.id);

/** A portal: two columns (one with a fixed base), a pinned beam into column A at z 4000 and a rigid beam between the column tops at z 6000. */
function portal(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'HEA200', start: [0, 0, 0], end: [0, 0, 6000], role: 'column' });
  doc = apply(doc, 'add_steel_member', {
    profile: 'HEA200',
    start: [6000, 0, 0],
    end: [6000, 0, 6000],
    role: 'column',
    baseFixity: 'fixed',
  });
  doc = apply(doc, 'add_steel_member', {
    profile: 'IPE300',
    start: [0, 0, 6000],
    end: [6000, 0, 6000],
    role: 'beam',
    startJoint: 'rigid',
    endJoint: 'rigid',
  });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE200', start: [0, 0, 4000], end: [-3000, 0, 4000], role: 'beam' });
  return apply(doc, 'add_steel_member', { profile: 'IPE100', start: [0, 0, 0], end: [6000, 0, 6000], role: 'brace' });
}

/** Sum of the GZ loads of a case, kN (udl over its range, else the member length). */
const verticalKn = (text: string, caseId: string): number => {
  const rows = text.split('\n').map((line) => line.split(' '));
  const node = new Map(rows.filter((row) => row[0] === 'NODE').map((row) => [row[1], row.slice(2).map(Number)]));
  const length = new Map(
    rows
      .filter((row) => row[0] === 'MEMBER')
      .map((row) => [row[1], Math.hypot(...[0, 1, 2].map((axis) => (node.get(row[3])?.[axis] ?? 0) - (node.get(row[2])?.[axis] ?? 0)))]),
  );
  return rows
    .filter((row) => row[0] === 'LOAD' && row[1] === caseId && row[5] === 'GZ')
    .reduce((sum, row) => {
      const span = row[4] === 'POINT' ? 1 : row[7] === undefined ? (length.get(row[3]) ?? 0) : Number(row[8]) - Number(row[7]);
      return sum + (Number(row[6]) * span) / 1000;
    }, 0);
};

describe('export_analysis_model', () => {
  it('has every steel member (split once where the beam frames into the column) and one node per distinct end point (VC-S3P-36)', () => {
    const doc = portal();
    const model = exported(doc);
    const members = ids(doc, 'member');
    expect(model.members.map((member) => member.id)).toEqual([`${members[0]}/1`, `${members[0]}/2`, ...members.slice(1)]);
    expect([...new Set(model.members.map((member) => member.parent))]).toEqual(members);
    const points = new Set(collectSteelBars(doc).flatMap((bar) => [bar.start, bar.end].map((point) => point.join(','))));
    expect(model.nodes).toHaveLength(points.size);
    expect(model.counts).toMatchObject({ nodes: points.size, members: members.length + 1, elements: members.length });
    expect(model.format).toBe('llull-sam-1');
    expect(model.text.startsWith('# llull-sam-1\nUNITS mm N\n')).toBe(true);
    expect(model.text.split('\n').filter((line) => line.startsWith('NODE ')).length).toBe(points.size);
    expect(model.text.split('\n').filter((line) => line.startsWith('MEMBER ')).length).toBe(members.length + 1);
  });

  it('keeps every id across exports and across edits that do not touch the member, and a note change', () => {
    const doc = portal();
    const first = exported(doc);
    expect(exported(doc)).toEqual(first);
    const [column] = ids(doc, 'member');
    const renamed = apply(doc, 'update_steel_member', { memberId: column, note: 'lift point' });
    expect(exported(renamed).members.map((member) => member.id)).toEqual(first.members.map((member) => member.id));
    expect(exported(renamed).nodes.map((node) => node.id)).toEqual(first.nodes.map((node) => node.id));
    const extra = apply(doc, 'add_steel_member', { profile: 'IPE200', start: [20000, 0, 3000], end: [24000, 0, 3000], role: 'beam' });
    const grown = exported(extra);
    expect(grown.members.slice(0, first.members.length)).toEqual(first.members);
    expect(grown.nodes.slice(0, first.nodes.length)).toEqual(first.nodes);
    expect(grown.sha256).not.toBe(first.sha256);
  });

  it('writes the releases: columns FF, beam ends P unless rigid, braces PP', () => {
    const doc = portal();
    const model = exported(doc);
    const byRole = (role: string): string[] => model.members.filter((member) => member.role === role).map((member) => member.releases);
    expect(byRole('column')).toEqual(['FF', 'FF', 'FF']);
    expect(byRole('beam')).toEqual(['FF', 'PP']);
    expect(byRole('brace')).toEqual(['PP']);
    expect(model.members[0]).toMatchObject({ section: 'HEA200' });
    expect(model.text).toContain(`MEMBER ${model.members[3]?.id} `);
  });

  it('supports each column base: pinned UX,UY,UZ, fixed all six; stacked columns have one support at the foot', () => {
    const doc = portal();
    const model = exported(doc);
    expect(model.supports.map((support) => support.dofs)).toEqual(['UX,UY,UZ', 'UX,UY,UZ,RX,RY,RZ']);
    const [first, second] = ids(doc, 'member');
    expect(model.supports.map((support) => support.node)).toEqual(['N0_0_0', 'N6000_0_0']);
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const stacked = apply(doc, 'add_steel_member', { profile: 'HEA200', start: [0, 0, 6000], end: [0, 0, 9000], role: 'column' });
    expect(exported(stacked).supports).toHaveLength(2);
  });

  it('writes the self-weight with the fireproofing mass: catalogue kg/m x g in N/mm, negative downward, in case G', () => {
    const doc = portal();
    const [, column, beam] = ids(doc, 'member');
    const plain = exported(doc);
    const bar = collectSteelBars(doc).find((candidate) => candidate.id === beam);
    const expected = -(bar?.profile === null || bar === undefined ? 0 : selfWeightPerMetre(bar.profile));
    expect(plain.text).toContain(`LOAD G member ${beam} UDL GZ ${+expected.toFixed(6)}`);
    expect(plain.counts).toMatchObject({ loadCases: 2, combinations: 2 });
    const protectedDoc = apply(doc, 'add_fireproofing', { memberIds: [column], type: 'box', thicknessMm: 50 });
    const withFire = collectSteelBars(protectedDoc).find((candidate) => candidate.id === column);
    expect(withFire?.fireproofingKgPerM).toBeGreaterThan(0);
    const heavier = -selfWeightPerMetre(
      withFire?.profile as NonNullable<typeof withFire>['profile'] & object,
      withFire?.fireproofingKgPerM ?? 0,
    );
    expect(exported(protectedDoc).text).toContain(`LOAD G member ${column} UDL GZ ${+heavier.toFixed(6)}`);
    expect(exported(protectedDoc).sha256).not.toBe(plain.sha256);
    const none = exported(doc, { includeLoads: false });
    expect(none.counts).toMatchObject({ loadCases: 0, loads: 0, combinations: 0 });
    expect(none.text).not.toContain('LOADCASE');
    expect(none.text).not.toContain('COMBINATION');
  });

  it('exports the floor, equipment and pipe loads check_steel_members derives, the imposed case, the combinations and an optional wind case', () => {
    let doc = portal();
    doc = apply(doc, 'add_slab', {
      boundary: [
        [0, -1500],
        [6000, -1500],
        [6000, 1500],
        [0, 1500],
      ],
      thickness: 150,
      offset: 6300,
      role: 'floor',
    });
    doc = apply(doc, 'add_equipment', { name: 'Skid', mark: 'SK-1', location: [3000, 0], size: [1000, 800, 800], weight: 2000 });
    const model = exported(doc);
    const text = model.text;
    expect(text).toContain('LOADCASE Q imposed');
    expect(text).toContain('COMBINATION ULS1 1.35 G 1.5 Q');
    expect(text).toContain('COMBINATION SLS1 1 G 1 Q');
    const beam = ids(doc, 'member')[2] as string;
    const imposed = text.split('\n').filter((line) => line.startsWith(`LOAD Q member ${beam}`));
    expect(imposed.length).toBeGreaterThan(0);
    expect(text).not.toContain('LOADCASE W');
    doc = apply(doc, 'add_level', { name: 'Floor', elevation: 6300 });
    const levelId = Object.values(doc.building?.levels ?? {}).find((level) => level.elevation === 6300)?.id;
    doc = apply(doc, 'add_equipment', { name: 'Drum', mark: 'D-1', location: [3000, 0], size: [1000, 800, 800], weight: 2000, levelId });
    const windy = exported(doc, { wind: { pressureKPa: 1.2, widthMm: 5000, direction: '+X' } });
    expect(windy.text).toContain('LOADCASE W wind (project input)');
    expect(windy.text).toContain('COMBINATION ULS2 1.35 G 1.5 W 1.05 Q');
    const columns = ids(doc, 'member').slice(0, 2);
    expect(windy.text).toContain(`LOAD W member ${columns[1]} UDL GX 6`);
    expect(windy.text).toContain('COMBINATION ULS3 1.35 G 1.5 Q 0.9 W');
    // uplift credits only what is there when drained: the drum on the floor has an operating weight only, so case E has none of its 2000 kg (19.6133 kN)
    expect(windy.text).toContain('LOADCASE E permanent with equipment and pipes empty');
    expect(windy.text).toContain('COMBINATION ULS4 1 E 1.5 W');
    expect(JSON.stringify(windy.warnings)).toContain('no empty weight is known for SK-1, D-1');
    expect(verticalKn(windy.text, 'E') - verticalKn(windy.text, 'G')).toBeCloseTo((2000 * 9.80665) / 1000, 3);
    expect(exported(portal(), { wind: { pressureKPa: 1.2, widthMm: 5000, direction: '+X' } }).text).toContain('COMBINATION ULS4 1 G 1.5 W');
    expect(windy.text).toContain('COMBINATION SLS2 1 G 1 W 0.7 Q');
    expect(windy.text).toContain('COMBINATION SLS3 1 G 1 Q 0.6 W');
    expect(windy.counts['combinations']).toBe(7);
    const storage = exported(doc, { wind: { pressureKPa: 1.2, widthMm: 5000, direction: '+X' }, imposedPsi0: 1 });
    expect(storage.text).toContain('COMBINATION ULS2 1.35 G 1.5 W 1.5 Q');
    expect(storage.text).toContain('COMBINATION SLS2 1 G 1 W 1 Q');
    expectRefusal(doc, 'export_analysis_model', { imposedPsi0: 1.5 }, 'CMD_INVALID_PARAMS');
    expect(exported(doc, { floorDeadLoad: 5 }).sha256).not.toBe(model.sha256);
  });

  it('does not count a secondary beam reaction twice: the primary gets no transferred point load, and the exported G of the beams equals their own derived loads', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    for (const at of [
      [0, 0],
      [6000, 0],
      [3000, 6000],
    ])
      doc = apply(doc, 'add_steel_member', { profile: 'HEA200', start: [...at, 0], end: [...at, 4000], role: 'column' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 4000], end: [6000, 0, 4000], role: 'beam' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE200', start: [3000, 6000, 4000], end: [3000, 0, 4000], role: 'beam' });
    doc = apply(doc, 'add_slab', {
      boundary: [
        [0, 0],
        [6000, 0],
        [6000, 6000],
        [0, 6000],
      ],
      thickness: 150,
      offset: 4300,
      role: 'floor',
    });
    const model = exported(doc, { floorDeadLoad: 3, imposedLoad: 3, pipeContentDensity: 1000, cableTrayWeight: 15 });
    const [primary, secondary] = ids(doc, 'member').slice(3) as [string, string];
    const lines = (member: string, kind: string): string[] =>
      model.text.split('\n').filter((line) => line.startsWith(`LOAD G member ${member}`) && line.includes(` ${kind} `));
    expect(lines(secondary, 'UDL').length).toBeGreaterThan(0);
    expect(lines(primary, 'POINT')).toEqual([]);
    const beams = analyseSteelStructure(doc, {
      floorDeadLoad: 3,
      slabSelfWeight: true,
      imposedLoad: 3,
      pipeContentDensity: 1000,
      cableTrayWeight: 15,
      notionalFactor: 0.005,
      deflectionRatio: 250,
      swayRatio: 300,
    }).beamLoads;
    const expected = beams.reduce(
      (sum, beam) =>
        sum +
        beam.pieces.reduce((acc, piece) => acc + piece.permanent * (piece.to - piece.from), 0) * 1000 +
        beam.points.filter((point) => point.transferred !== true).reduce((acc, point) => acc + point.permanent, 0) * 1000,
      0,
    );
    const total = model.text
      .split('\n')
      .filter(
        (line) => line.startsWith('LOAD G member') && [primary, secondary].some((member) => line.startsWith(`LOAD G member ${member}`)),
      )
      .reduce((sum, line) => {
        const f = line.split(' ');
        if (f[4] === 'POINT') return sum + Number(f[6]);
        const member = model.members.find((candidate) => candidate.id === f[3]);
        const [from, to] = (member?.nodes ?? []).map((id) => model.nodes.find((node) => node.id === id)?.point ?? [0, 0, 0]);
        const whole = Math.hypot((to?.[0] ?? 0) - (from?.[0] ?? 0), (to?.[1] ?? 0) - (from?.[1] ?? 0), (to?.[2] ?? 0) - (from?.[2] ?? 0));
        const length = f.length > 7 ? Number(f[8]) - Number(f[7]) : whole;
        return sum + Number(f[6]) * length;
      }, 0);
    expect(-total).toBeCloseTo(expected, -1);
  });

  it('puts a load on the split piece it falls on: a point load on the hosting column goes to one piece with its offset', () => {
    const doc = portal();
    const model = exported(doc);
    const [column] = ids(doc, 'member');
    const lines = model.text.split('\n').filter((line) => line.startsWith(`LOAD G member ${column}/`));
    expect(lines.map((line) => line.split(' ')[3])).toEqual([`${column}/1`, `${column}/2`]);
  });

  it('splits the column where the beam ends on it: the pieces share the beam node and are F-continuous; splitAtJoints false lists the end as unconnected instead', () => {
    const doc = portal();
    const model = exported(doc);
    const [column, , , beam] = ids(doc, 'member');
    expect(model.unconnected).toEqual([]);
    const [low, high] = model.members.filter((member) => member.parent === column);
    expect(low?.id).toBe(`${column}/1`);
    expect(low?.nodes[1]).toBe('N0_0_4000');
    expect(high?.nodes[0]).toBe('N0_0_4000');
    expect(model.members.find((member) => member.parent === beam)?.nodes[0]).toBe('N0_0_4000');
    const whole = exported(doc, { splitAtJoints: false });
    expect(whole.unconnected).toEqual(expect.arrayContaining([{ member: beam, end: 'start', host: column }]));
    expect(whole.text).toContain(`# UNCONNECTED ${beam} start lies on ${column}`);
    expect(whole.warnings.some((warning) => warning.includes('member end'))).toBe(true);
    expect(whole.counts).toMatchObject({ members: whole.counts['elements'] });
  });

  it('scopes to a level, tolerates unknown sections and empty documents, and refuses an unknown level', () => {
    const doc = portal();
    expect(exported(doc, { levelId: Object.keys(doc.building?.levels ?? {})[0] }).counts['members']).toBe(6);
    const target = ids(doc, 'member')[2] as string;
    const element = doc.building?.elements[target];
    const odd: CadDocument = {
      ...doc,
      building: {
        ...(doc.building as NonNullable<CadDocument['building']>),
        elements: { ...doc.building?.elements, [target]: { ...element, profile: 'XYZ 1' } as never },
      },
    };
    const warned = exported(odd);
    expect(warned.warnings.some((warning) => warning.includes('"XYZ_1" is not in the steel catalogue'))).toBe(true);
    expect(warned.counts['loads']).toBeGreaterThan(0);
    expect(warned.text).toContain(' XYZ_1 ');
    const empty = exported(createEmptyDocument());
    expect(empty.counts).toMatchObject({ nodes: 0, members: 0, supports: 0, loads: 0 });
    expect(empty.text.startsWith('# llull-sam-1\nUNITS mm N\nLOADCASE G ')).toBe(true);
    const refused = execute(doc, 'export_analysis_model', { levelId: 'nothing' });
    expect(refused.summary).toContain('nothing');
    expect(refused.document).toBe(doc);
    expectRefusal(doc, 'export_analysis_model', { format: 'staad' }, 'CMD_INVALID_PARAMS');
  });

  it('keeps node ids when an untouched member is deleted, and writes no # inside a field', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', {
      profile: 'HEA200',
      start: [0, 0, 0],
      end: [0, 0, 6000],
      role: 'column',
      material: 'S355 #2 grade',
    });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 6000], end: [6000, 0, 6000], role: 'beam' });
    const before = exported(doc);
    expect(before.members[0]?.material).toBe('S355_2_grade');
    expect(
      before.text
        .split('\n')
        .filter((line) => line.startsWith('MEMBER'))
        .every((line) => !line.includes('#')),
    ).toBe(true);
    const column = ids(doc, 'member')[0] as string;
    const removed = execute(doc, 'delete_building_element', { elementIds: [column] }).document;
    const after = exported(removed);
    expect(after.members[0]?.nodes).toEqual(before.members[1]?.nodes);
  });

  it('is pure: the document is untouched and a second export is byte-identical', () => {
    const doc = portal();
    const before = JSON.stringify(doc);
    const first = ok(doc, 'export_analysis_model', {});
    expect(JSON.stringify(doc)).toBe(before);
    expect(first.document).toBe(doc);
    expect(first.affected).toEqual([]);
    expect(ok(doc, 'export_analysis_model', {}).data).toEqual(first.data);
  });
});
