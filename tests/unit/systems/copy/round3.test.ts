/** S3P-M10 round 3 regressions (probes g-p): package reading, packages of every kind load, linked skids and runs, set cap, ReDoS, terminals, bulkload, tagMap. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getCatalogModel } from '@aec/plant/catalog/store';
import { getPiping } from '@aec/plant/piping/model';
import { runCopy } from '@aec/systems/copy/engine';
import { copyTransform } from '@aec/systems/copy/transform';
import { getHvac } from '@aec/systems/hvac/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { assemblyDoc } from '../../plant/equipment/s3pFixtures';
import { cs150Document, rteJson, valveScene } from '../../plant/piping/rteFixtures';
import { mainDoc } from '../hvac/fixtures';
import { routedDoc } from '../electrical/fixtures';
import { supportScene } from '../supports/fixtures';

interface Exported {
  files: Array<{ content: string }>;
  requires: Record<string, string[]>;
}
interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  newTags: string[];
  warnings: string[];
}

const loads = (doc: CadDocument): boolean => {
  try {
    deserializeDocument(serializeDocument(doc));
    return true;
  } catch {
    return false;
  }
};
const packageLoads = (json: string): boolean => {
  const probe = createEmptyDocument();
  const loaded = execute(probe, 'load_document', { json });
  return loaded.rejected !== true && loaded.document !== probe;
};

describe('an invalid package is not the target document', () => {
  const populated = apply(apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 }), 'add_equipment', {
    name: 'Z',
    mark: 'ZZ-1',
    location: [0, 0],
    size: [1000, 500, 800],
    weight: 10,
  });

  it('garbage, a wrong format and an envelope without a document leave a populated target unchanged with CPY_PACKAGE_INVALID', () => {
    for (const json of [
      'not json',
      '{"format":"nope"}',
      '{"format":"llull-document","version":3}',
      '{"format":"llull-document","version":3,"document":{}}',
    ])
      expectRefusal(populated, 'import_plant_set', { json }, 'CPY_PACKAGE_INVALID');
  });
});

describe('packages of every kind load on their own and are deterministic', () => {
  const kinds: Array<[string, () => { doc: CadDocument; ids: string[] }]> = [
    ['duct run', () => ({ doc: mainDoc(), ids: ['AHU-101', getHvac(mainDoc()).runOrder[0] as string] })],
    ['containment run with cables', () => ({ doc: routedDoc(), ids: [...(routedDoc().systems?.electrical?.runOrder ?? [])] })],
    ['supports', () => ({ doc: supportScene(13), ids: [supportScene(13).plant?.piping?.runOrder[0] as string] })],
    ['piping', () => ({ doc: valveScene().doc, ids: ['P-101', 'V-101', valveScene().line] })],
  ];
  for (const [kind, build] of kinds)
    it(`${kind}: export -> load_document works, two exports are identical`, () => {
      const { doc, ids } = build();
      const first = data<Exported>(doc, 'export_plant_set', { objectIds: ids });
      const second = data<Exported>(doc, 'export_plant_set', { objectIds: ids });
      expect(packageLoads(first.files[0]?.content as string)).toBe(true);
      expect(second.files[0]?.content).toBe(first.files[0]?.content);
    });

  it('requires lists the HVAC / containment / support references and an import without them is refused naming them', () => {
    const duct = data<Exported>(mainDoc(), 'export_plant_set', { objectIds: ['AHU-101', getHvac(mainDoc()).runOrder[0] as string] });
    expect(duct.requires['hvacSpecs']).toEqual(['GALV-LP']);
    expect(duct.requires['hvacSystems']).toEqual(['SA-1']);
    const bare = apply(createEmptyDocument(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    expect(expectRefusal(bare, 'import_plant_set', { json: duct.files[0]?.content }, 'CPY_PACKAGE_MISSING').summary).toContain(
      'HVAC spec GALV-LP',
    );
    const tray = data<Exported>(routedDoc(), 'export_plant_set', { objectIds: [...(routedDoc().systems?.electrical?.runOrder ?? [])] });
    expect(tray.requires['electricalSpecs']?.length).toBeGreaterThan(0);
    const supports = data<Exported>(supportScene(13), 'export_plant_set', {
      objectIds: [supportScene(13).plant?.piping?.runOrder[0] as string],
    });
    expect(supports.requires['supportAssemblies']).toEqual(['RH-1']);
  });
});

describe('linked replicas after unrelated steps', () => {
  it('a linked skid replica keeps its own children when its source changes, and the document loads', () => {
    const linked = ok(assemblyDoc(), 'copy_objects_with_relationships', { objectIds: ['SK-1'], offset: [0, 50000, 0], linked: true });
    const changed = apply(linked.document, 'add_nozzle', {
      equipment: 'SK-1',
      mark: 'N9',
      dn: 50,
      rating: 'CL150',
      location: { on: 'free', position: [500, 0, 400], direction: [1, 0, 0] },
      projection: 100,
    });
    const skids = Object.values(changed.building?.elements ?? {}).filter(
      (element) =>
        element.category === 'equipment' && element.plant?.template.kind === 'assembly' && element.plant.template.type === 'skid',
    );
    const children = skids.map((element) =>
      element.category === 'equipment' && element.plant?.template.kind === 'assembly' ? element.plant.template.children : undefined,
    );
    expect(children[0]).not.toEqual(children[1]);
    expect(loads(changed)).toBe(true);
  });

  it('moving the source equipment and then running an unrelated command leaves the replica run unbroken, and a replay agrees', () => {
    const { doc, line } = valveScene();
    const linked = ok(doc, 'copy_objects_with_relationships', { objectIds: ['P-101', 'V-101', line], offset: [0, 8000, 0], linked: true });
    const copyRun = (linked.data as Out).created.find((item) => item.kind === 'run')?.id as string;
    const pump = Object.values(doc.building?.elements ?? {}).find((element) => element.mark === 'P-101')?.id as string;
    const moved = ok(linked.document, 'move_building_element', { elementIds: [pump], delta: [0, 300] }).document;
    const after = apply(moved, 'add_level', { name: 'L2', elevation: 6000, height: 3000 });
    expect(getPiping(moved).runs[copyRun]?.broken?.code).toBe(getPiping(moved).runs[getPiping(moved).runOrder[0] as string]?.broken?.code);
    expect(getPiping(after).runs[copyRun]?.broken?.code).toBe(getPiping(after).runs[getPiping(after).runOrder[0] as string]?.broken?.code);
    const replayed = ok(after, 'replay_history', {});
    expect(JSON.stringify(getPiping(replayed.document).runs[copyRun])).toBe(JSON.stringify(getPiping(after).runs[copyRun]));
  });
});

describe('set size', () => {
  it('a closed set over the cap is refused', () => {
    const base = apply(apply(createEmptyDocument(), 'add_level', { name: 'G', elevation: 0, height: 3000 }), 'add_equipment', {
      name: 'P',
      mark: 'P-0',
      location: [0, 0],
      size: [10, 10, 10],
      weight: 1,
    });
    const only = Object.values(base.building?.elements ?? {}).find((element) => element.category === 'equipment');
    const elements: Record<string, unknown> = {};
    for (let k = 0; k < 5001; k += 1) elements[`equipment-${k + 1}`] = { ...only, id: `equipment-${k + 1}`, mark: `Q-${k}` };
    const big = { ...base, building: { ...base.building, elements, elementOrder: Object.keys(elements) } } as unknown as CadDocument;
    const result = runCopy({
      doc: big,
      ctx: undefined,
      objectIds: [],
      everything: true,
      transform: copyTransform([0, 0, 0], 0, [0, 0, 0]),
      request: { tagMap: {}, specMap: {}, behaviours: {}, fallback: 'skip' },
    });
    expect(result).toMatchObject({ ok: false, code: 'CPY_SET_TOO_LARGE' });
  });
});

describe('overlapping repeats and tag length', () => {
  it('adjacent unbounded repeats are accepted (linear matcher) and a tag over the length cap is refused by parse_tag', () => {
    const doc = createEmptyDocument();
    for (const pattern of [`${'[a-z]*'.repeat(10)}0`, 'a*a*a*', '(?:ab)*(?:ab)*(?:ab)*', '[a-z]{1,}[a-z]{1,}[a-z]{1,}'])
      expect(
        execute(doc, 'define_tag_grammar', {
          id: 'Poly',
          segments: [
            { kind: 'reference', name: 'r', pattern },
            { kind: 'literal', text: 'Z' },
          ],
        }).rejected,
        pattern,
      ).toBeUndefined();
    expect(
      execute(doc, 'define_tag_grammar', { id: 'Ok', segments: [{ kind: 'reference', name: 'r', pattern: '[a-z]+\\d*' }] }).rejected,
    ).toBeUndefined();
    expect(execute(doc, 'parse_tag', { tag: 'a'.repeat(300), grammar: 'support' }).rejected).toBe(true);
  });
});

describe('terminals, ids and mapping of ducts', () => {
  it('a terminal keeps its space when the space is copied; created / mapping name the source ids of components and terminals', () => {
    let doc = mainDoc();
    const run = getHvac(doc).runOrder[0] as string;
    doc = apply(doc, 'define_space', { name: 'ROOM', kind: 'zone', box: { min: [0, 0, 0], max: [9000, 9000, 9000] } });
    const space = Object.keys(doc.systems?.spaces?.spaces ?? {})[0] as string;
    doc = apply(doc, 'insert_duct_component', { runId: run, at: { leg: 0, distance: 1000 }, type: 'volume_damper', lossCoefficient: 0.2 });
    doc = apply(doc, 'add_air_terminal', {
      runId: run,
      port: 'end',
      type: 'diffuser',
      designFlowM3s: 0.4,
      pressureDropPa: 25,
      spaceId: space,
    });
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['AHU-101', run, 'ROOM'], offset: [0, 20000, 0] });
    const out = result.data as Out & { mapping: Array<{ from: string; to: string }> };
    const sourceTerminal = Object.keys(getHvac(doc).terminals)[0] as string;
    const sourceComponent = Object.keys(getHvac(doc).components)[0] as string;
    const terminal = out.created.find((item) => item.kind === 'airTerminal');
    expect(terminal?.from).toBe(sourceTerminal);
    expect(out.created.find((item) => item.kind === 'ductComponent')?.from).toBe(sourceComponent);
    expect(out.mapping).toEqual(expect.arrayContaining([{ from: sourceTerminal, to: terminal?.id }]));
    const copySpace = out.created.find((item) => item.kind === 'space')?.id;
    expect(getHvac(result.document).terminals[terminal?.id as string]?.spaceId).toBe(copySpace);
    expect(out.warnings.join()).not.toContain('serves no space');
    const withoutSpace = ok(doc, 'copy_objects_with_relationships', { objectIds: ['AHU-101', run], offset: [0, 20000, 0] });
    expect((withoutSpace.data as Out).warnings.join()).toContain('serves no space');
  });
});

describe('catalogue bulkload that empties a family, tagMap on import', () => {
  it('a family whose every size is deleted is dropped and the catalogue can be imported again', () => {
    const base = rteJson<{ families: Array<{ sizes: Array<Record<string, unknown>> }> } & Record<string, unknown>>(
      'catalog_stub_cs150.json',
    );
    const loaded = apply(createEmptyDocument(), 'import_piping_catalog', { catalog: base });
    const family = base.families[0] as { sizes: Array<Record<string, unknown>> };
    const emptied = ok(loaded, 'import_piping_catalog', {
      catalog: { ...base, families: [{ ...family, sizes: family.sizes.map((size) => ({ ...size, flag: 'D' })) }] },
      mode: 'bulkload',
    }).document;
    const families = Object.values(getCatalogModel(emptied).catalogs)[0]?.families ?? [];
    expect(families.every((item) => item.sizes.length > 0)).toBe(true);
    expect(loads(emptied)).toBe(true);
    expect(execute(emptied, 'import_piping_catalog', { catalog: base, mode: 'bulkload' }).rejected).toBeUndefined();
  });

  it('a tagMap value wins over keeping the tag on import', () => {
    let source = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    source = apply(source, 'add_equipment', { name: 'Pump', mark: 'P-9', location: [0, 0], size: [1000, 500, 800], weight: 10 });
    source = apply(source, 'add_steel_member', { profile: 'IPE300', start: [0, 3000, 3000], end: [3000, 3000, 3000] });
    const member = source.building?.elementOrder.at(-1) as string;
    const mark = source.building?.elements[member]?.mark as string;
    const json = data<Exported>(source, 'export_plant_set', { objectIds: ['P-9', member] }).files[0]?.content as string;
    const target = apply(cs150Document(), 'add_level', { name: 'Grade', elevation: 0, height: 3000 });
    const result = ok(target, 'import_plant_set', { json, tagMap: { 'P-9': 'PX-1', [mark]: 'MX-1' } });
    expect((result.data as Out).newTags).toEqual(expect.arrayContaining(['PX-1', 'MX-1']));
  });
});
