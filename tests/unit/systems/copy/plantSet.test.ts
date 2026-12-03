/** export_plant_set / import_plant_set (S3P-PRJ-06): a plant set with geometry between two documents. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getPiping } from '@aec/plant/piping/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { cs150Document, valveScene } from '../../plant/piping/rteFixtures';

interface Exported {
  files: Array<{ name: string; format: string; content: string; sha256: string }>;
  requires: { specs: string[]; levels: number[] };
  counts: Record<string, number>;
  openConnections: unknown[];
}
interface Imported {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  newTags: string[];
  warnings: string[];
}

describe('plant set between documents', () => {
  const { doc, line } = valveScene();
  const exported = data<Exported>(doc, 'export_plant_set', { objectIds: ['P-101', 'V-101', line] });
  const json = exported.files[0]?.content as string;
  const levelElevation = exported.requires.levels[0] as number;
  const target = (): ReturnType<typeof cs150Document> => {
    const base = cs150Document();
    return base.building?.levelOrder.length ? base : apply(base, 'add_level', { name: 'Grade', elevation: levelElevation, height: 6000 });
  };

  it('exports a self-contained package: the set, its specs and levels, tags unchanged', () => {
    expect(exported.files[0]?.format).toBe('llull-plant-set/1');
    expect(exported.files[0]?.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(exported.requires.specs).toEqual(['CS150']);
    expect(exported.counts).toMatchObject({ equipment: 2, line: 1, run: 1 });
    expect(JSON.parse(json).format).toBe('llull-document');
    const before = JSON.stringify(doc);
    execute(doc, 'export_plant_set', { objectIds: ['P-101'] });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('imports the set into another document with its runs derived, tags kept, moved by an offset', () => {
    const result = ok(target(), 'import_plant_set', { json, offset: [0, 20000, 0] });
    const out = result.data as Imported;
    expect(out.newTags).toEqual(expect.arrayContaining(['P-101', 'V-101', '100-P-1001-CS150']));
    const piping = getPiping(result.document);
    expect(piping.runOrder).toHaveLength(1);
    const run = piping.runs[piping.runOrder[0] as string];
    expect(run?.broken).toBeUndefined();
    expect(run?.start.point[1]).toBeGreaterThanOrEqual(20000 - 1000);
    const again = ok(result.document, 'import_plant_set', { json, offset: [0, 40000, 0] });
    expect((again.data as Imported).newTags).toEqual(expect.arrayContaining(['P-102', 'V-102']));
  });

  it('refuses what is missing here and what is not a package', () => {
    expectRefusal(createEmptyDocument(), 'import_plant_set', { json }, 'CPY_PACKAGE_MISSING');
    expectRefusal(cs150Document(), 'import_plant_set', { json }, 'CPY_PACKAGE_MISSING');
    expectRefusal(target(), 'import_plant_set', { json, specMap: { CS150: 'NOPE' } }, 'CPY_PACKAGE_MISSING');
    expectRefusal(target(), 'import_plant_set', { json: '{"format":"nope"}' }, 'CPY_PACKAGE_INVALID');
    expectRefusal(target(), 'import_plant_set', { json: 'not json' }, 'CPY_PACKAGE_INVALID');
    expectRefusal(
      target(),
      'import_plant_set',
      { json: JSON.stringify({ format: 'llull-document', version: 3, document: { units: 'mm' } }) },
      'CPY_PACKAGE_INVALID',
    );
    expectRefusal(apply(target(), 'set_units', { units: 'm' }), 'import_plant_set', { json }, 'CPY_PACKAGE_MISSING');
    expectRefusal(target(), 'export_plant_set', { objectIds: ['nope'] }, 'CPY_OBJECT_UNKNOWN');
    expectRefusal(target(), 'export_plant_set', { objectIds: [] }, 'CPY_NOTHING_TO_COPY');
  });

  it('is pure', () => {
    const t = target();
    const before = JSON.stringify(t);
    execute(t, 'import_plant_set', { json });
    expect(JSON.stringify(t)).toBe(before);
  });
});

describe('package edge cases', () => {
  it('a target without a level at the package elevation is refused naming the elevation; a set with a space, a member and a tray exports and imports', () => {
    const { doc, line } = valveScene();
    const json = data<Exported>(doc, 'export_plant_set', { objectIds: ['P-101', 'V-101', line] }).files[0]?.content as string;
    const shifted = apply(cs150Document(), 'add_level', { name: 'Deck', elevation: 777, height: 3000 });
    const refused = expectRefusal(shifted, 'import_plant_set', { json }, 'CPY_PACKAGE_MISSING');
    expect(refused.summary).toContain('no level at elevation');
    let mixed = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    mixed = apply(mixed, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 3000], end: [3000, 0, 3000] });
    mixed = apply(mixed, 'add_cable_tray', {
      points: [
        [0, 2000, 2000],
        [3000, 2000, 2000],
      ],
      width: 300,
      height: 100,
      system: 'power',
    });
    mixed = apply(mixed, 'define_space', { name: 'AREA-A', kind: 'area', box: { min: [0, 0, 0], max: [4000, 4000, 4000] } });
    const members = Object.keys(mixed.building?.elements ?? {});
    const package_ = data<Exported>(mixed, 'export_plant_set', { objectIds: [...members, 'AREA-A'] });
    expect(package_.counts).toMatchObject({ element: 2, space: 1 });
    const imported = ok(apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 }), 'import_plant_set', {
      json: package_.files[0]?.content,
      offset: [0, 9000],
      rotationDeg: 90,
      rotationCentre: [0, 0],
    });
    expect((imported.data as Imported).created.map((item) => item.kind).sort()).toEqual(['element', 'element', 'space']);
  });
});

describe('package levels and tags', () => {
  it('a level of the source that no object uses need not exist in the target; a taken tag is counted on, a tagMap value is used', () => {
    let source = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    source = apply(source, 'add_level', { name: 'Unused', elevation: 9000, height: 3000 });
    const grade = source.building?.levelOrder[0] as string;
    source = apply(source, 'add_equipment', {
      name: 'Pump',
      mark: 'P-9',
      location: [0, 0],
      size: [1000, 500, 800],
      weight: 10,
      levelId: grade,
    });
    const json = data<Exported>(source, 'export_plant_set', { objectIds: ['P-9'] }).files[0]?.content as string;
    const target = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    const first = ok(target, 'import_plant_set', { json });
    expect((first.data as Imported).newTags).toEqual(['P-9']);
    const second = ok(first.document, 'import_plant_set', { json });
    expect((second.data as Imported).newTags).toEqual(['P-10']);
    const mapped = ok(first.document, 'import_plant_set', { json, tagMap: { 'P-9': 'PX-1' } });
    expect((mapped.data as Imported).newTags).toEqual(['PX-1']);
    expectRefusal(first.document, 'import_plant_set', { json, tagMap: { 'P-9': 'P-9' } }, 'CPY_COPY_FAILED');
    expectRefusal(first.document, 'import_plant_set', { json, offset: [0, 0, Number.NaN] }, 'CMD_INVALID_PARAMS');
  });
});
