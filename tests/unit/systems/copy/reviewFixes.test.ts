/** Regression tests of the S3P-M10 review round (probes a-f): linked replicas and runs, select list file bounds, ReDoS patterns, line swaps, member constraints, open connections. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getPiping } from '@aec/plant/piping/model';
import { getPlantData } from '@aec/plant/data/model';
import { plantDataErrors } from '@aec/plant/data/validate';
import { getCopy } from '@aec/systems/copy/model';
import { copyBehaviour } from '@aec/systems/copy/registry';
import { getSupports } from '@aec/systems/supports/model';
import { namingErrors } from '@aec/systems/naming/validate';
import { parseTag } from '@aec/systems/naming/grammar';
import { patternProblem } from '@aec/systems/naming/bounds';
import { apply, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { hierarchyDocument } from '../../plant/data/dataFixtures';
import { valveScene } from '../../plant/piping/rteFixtures';
import { supportScene } from '../supports/fixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  openConnections: Array<{ relation: string; direction: string; inside: { kind: string }; outside: { kind: string } }>;
  libraryReferences: Array<{ relation: string }>;
  warnings: string[];
  links: Array<{ kind: string }>;
}

const reload = (doc: CadDocument): CadDocument => {
  const loaded = deserializeDocument(serializeDocument(doc)) as unknown as { document?: CadDocument };
  return loaded.document ?? (loaded as unknown as CadDocument);
};

describe('linked replicas with runs (probe b)', () => {
  const { doc, line } = valveScene();
  const linked = ok(doc, 'copy_objects_with_relationships', { objectIds: ['P-101', 'V-101', line], offset: [0, 8000, 0], linked: true });
  const out = linked.data as Out;
  const sourceRun = getPiping(doc).runOrder[0] as string;
  const copyRun = out.created.find((item) => item.kind === 'run')?.id as string;
  const moveNozzle = { equipment: 'P-101', mark: 'N2', location: { on: 'free', position: [0, 300, 900], direction: [0, 1, 0] } };

  it('links the equipment, the run and (when present) the supports', () => {
    expect(out.links.map((item) => item.kind).sort()).toEqual(['equipment', 'equipment', 'run']);
    expect(getCopy(linked.document).linkOrder).toHaveLength(3);
  });

  it('a source nozzle edit breaks the copied run exactly as it breaks the source run, and a load agrees', () => {
    const edited = ok(linked.document, 'update_nozzle', moveNozzle).document;
    const piping = getPiping(edited);
    expect(piping.runs[sourceRun]?.broken?.code).toBeDefined();
    expect(piping.runs[copyRun]?.broken?.code).toBe(piping.runs[sourceRun]?.broken?.code);
    const loaded = getPiping(reload(edited));
    expect(loaded.runs[copyRun]?.broken?.code).toBe(piping.runs[copyRun]?.broken?.code);
  });

  it('deleting the source nozzle is refused while a run is connected to the replica nozzle', () => {
    const refused = expectRefusal(linked.document, 'delete_nozzle', { equipment: 'P-101', mark: 'N2', force: true }, 'EQP_PORT_CONNECTED');
    expect(refused.error?.ids).toContain(copyRun);
    const released = apply(linked.document, 'release_copy_links', {});
    expect(execute(released, 'delete_nozzle', { equipment: 'P-101', mark: 'N2', force: true }).rejected).toBeUndefined();
  });

  it('a replica run follows a change of its source run', () => {
    const edited = ok(linked.document, 'edit_route', { runId: sourceRun, op: 'stretch_leg', index: 0, length: 1600 });
    expect(edited.rejected).toBeUndefined();
    const piping = getPiping(edited.document);
    expect(piping.runs[copyRun]?.pis[0]?.[2]).toBeCloseTo(piping.runs[sourceRun]?.pis[0]?.[2] as number, 6);
    expect(piping.runs[copyRun]?.pis[0]?.[1]).toBeCloseTo((piping.runs[sourceRun]?.pis[0]?.[1] as number) + 8000, 6);
  });

  it('release is pure and replay gives the same copy slice', () => {
    const replayed = ok(linked.document, 'replay_history', {});
    expect(JSON.stringify(replayed.document.systems?.copy)).toBe(JSON.stringify(linked.document.systems?.copy));
  });
});

describe('linked supports', () => {
  it('a replica support follows the position and template of its source', () => {
    const scene = supportScene(13);
    const run = scene.plant?.piping?.runOrder[0] as string;
    const linked = ok(scene, 'copy_objects_with_relationships', { objectIds: [run], offset: [0, 5000, 0], linked: true });
    const support = (linked.data as Out).created.filter((item) => item.kind === 'support');
    expect(support).toHaveLength(3);
    const sourceId = getSupports(scene).supportOrder[0] as string;
    const slice = getSupports(linked.document);
    const moved = {
      ...linked.document,
      systems: {
        ...linked.document.systems,
        supports: { ...slice, supports: { ...slice.supports, [sourceId]: { ...slice.supports[sourceId], alongMm: 1234 } } },
      },
    } as CadDocument;
    const behaviour = copyBehaviour('support')?.link;
    const replicaId = support[0]?.id as string;
    expect(behaviour?.signature(moved, sourceId)).not.toBe(behaviour?.signature(linked.document, sourceId));
    const synced = behaviour?.resync(
      moved,
      sourceId,
      replicaId,
      { kind: 'copy', rotation: 0, dz: 0, vertical: true, linear: [1, 0, 0, 1] } as never,
      null,
    ) as CadDocument;
    expect(getSupports(synced).supports[replicaId]?.alongMm).toBe(1234);
    expect(getSupports(synced).supports[replicaId]?.runId).toBe(slice.supports[replicaId]?.runId);
  });
});

describe('select list file rows (probe c)', () => {
  it('an oversized code or label in a CSV is refused with its cell, so a saved document always loads', () => {
    const long = 'X'.repeat(500);
    const refused = expectRefusal(
      hierarchyDocument(),
      'import_select_list',
      { id: 'L', csv: `Code,Label\n${long},fine\nOK,fine\n` },
      'DAT_SELECT_LIST_INVALID',
    );
    expect(refused.error?.paths).toEqual(['A2']);
    expectRefusal(
      hierarchyDocument(),
      'import_select_list',
      { id: 'L', csv: `Code,Label\nOK,${'y'.repeat(1000)}\n` },
      'DAT_SELECT_LIST_INVALID',
    );
    const fine = ok(hierarchyDocument(), 'import_select_list', { id: 'L', csv: 'Code,Label\nA,one\nB,two\n' });
    expect(plantDataErrors(getPlantData(fine.document))).toEqual([]);
    expect(reload(fine.document)).toBeDefined();
  });

  it('a flag that is not A / M / D is refused with its cell', () => {
    const refused = expectRefusal(
      hierarchyDocument(),
      'import_select_list',
      { id: 'L', mode: 'bulkload', csv: 'Code,Flag\nP,A\nCW,Del\n' },
      'DAT_SELECT_LIST_INVALID',
    );
    expect(refused.error?.paths).toEqual(['B3']);
    expect(
      ok(hierarchyDocument(), 'import_select_list', { id: 'L', mode: 'bulkload', csv: 'Code,Flag\nP,a\nCW,\n' }).rejected,
    ).toBeUndefined();
  });
});

describe('reference patterns (probe d)', () => {
  it('define_tag_grammar refuses capture groups, back references, lookarounds, anchors and unsupported escapes; nested quantifiers are fine (linear matcher)', () => {
    for (const pattern of [
      '(a)\\1',
      '(a)',
      '(?=a)a',
      '(?<=a)a',
      '^a',
      'a$',
      '\\bx',
      '(?i)a',
      'a*?',
      'a{2,1}',
      '[b-a]',
      '[a',
      '(?:a',
      '\\p{L}',
    ])
      expectRefusal(
        createEmptyDocument(),
        'define_tag_grammar',
        {
          id: 'Evil',
          segments: [
            { kind: 'reference', name: 'r', pattern },
            { kind: 'literal', text: 'Z' },
          ],
        },
        'NAM_GRAMMAR_INVALID',
      );
    for (const pattern of [
      '[A-Z]{3}',
      '(?:ab)+',
      '[a-z]+\\d*',
      'a|b',
      '(?:a|b)',
      '\\.',
      '(?:a+)+Z',
      '(?:a|aa)+',
      '(?:a*)*',
      '(?:(?:a|b)c)+',
      'a?'.repeat(28) + 'b',
    ])
      expect(patternProblem(pattern), pattern).toBeNull();
  });

  it('a loaded document with an unsupported pattern is refused', () => {
    const base = {
      version: 1,
      grammarOrder: ['E'],
      rules: {},
      grammars: {
        E: {
          id: 'E',
          segments: [
            { kind: 'reference', name: 'r', pattern: '(a)\\1' },
            { kind: 'literal', text: 'Z' },
          ],
        },
      },
    };
    expect(namingErrors(base).join()).toContain('non-capturing');
  });

  it('an allowed pattern that overlaps itself still ends on a 40 character tag', () => {
    const grammar = {
      id: 'Overlap',
      separator: '',
      segments: ['r1', 'r2', 'r3', 'r4']
        .map((name) => ({ kind: 'reference' as const, name, pattern: 'a+' }))
        .concat([{ kind: 'reference' as const, name: 'r5', pattern: 'b' }]),
    };
    expect(parseTag(grammar, `${'a'.repeat(40)}!`).ok).toBe(false);
  });
});

describe('line number swap (probe a)', () => {
  it('two lines swap their numbers through temporary numbers', () => {
    const { doc, line } = valveScene();
    const two = ok(doc, 'copy_objects_with_relationships', { objectIds: [line], offset: [0, 3000, 0] }).document;
    const numbers = getPiping(two).lineOrder.map((id) => getPiping(two).lines[id]?.lineNumber as string);
    const swapped = ok(two, 'retag_objects', {
      kind: 'line',
      renames: [
        { object: numbers[0] as string, tag: numbers[1] as string },
        { object: numbers[1] as string, tag: numbers[0] as string },
      ],
    });
    expect(getPiping(swapped.document).lineOrder.map((id) => getPiping(swapped.document).lines[id]?.lineNumber)).toEqual([
      numbers[1],
      numbers[0],
    ]);
    expect(swapped.data).toMatchObject({ collisions: [] });
  });
});

describe('placement constraint on a copied member (probe e)', () => {
  it('is retargeted to the copy of the member', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    doc = apply(doc, 'add_steel_member', { profile: 'HEB200', start: [0, 0, 0], end: [0, 0, 4000] });
    const member = doc.building?.elementOrder.at(-1) as string;
    doc = apply(doc, 'add_equipment', { name: 'C', mark: 'C-1', location: [1000, 0], size: [800, 800, 800], weight: 10 });
    doc = apply(doc, 'place_equipment_relative', { equipment: 'C-1', reference: { member: { member, at: 'start' } }, offsetMm: [1000, 0] });
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['C-1', member], offset: [0, 6000, 0] });
    const copiedMember = (result.data as Out).created.find((item) => item.kind === 'element')?.id;
    const references = Object.values(result.document.systems?.placement?.constraints ?? {}).map((constraint) => constraint.reference);
    expect(references).toContainEqual({ kind: 'member', memberId: copiedMember, at: 'start' });
    expect((result.data as Out).warnings.join()).not.toContain('placement constraint');
  });
});

describe('open connections and fallbacks (probes a, f)', () => {
  const { doc, line } = valveScene();
  const plane = { point: [10000, 0, 0], normal: [1, 0, 0] };

  it('an object that was skipped leaves its connections open, and the spec is a library reference, not a cut connection', () => {
    const result = ok(doc, 'mirror_objects', { objectIds: ['P-101', 'V-101', line], plane, behaviours: { 'P-101': 'skip' } });
    const out = result.data as Out;
    expect(out.openConnections.some((item) => item.relation === 'connectsTo')).toBe(true);
    expect(out.openConnections.some((item) => item.relation === 'usesSpec')).toBe(false);
    expect(out.libraryReferences).toEqual([expect.objectContaining({ relation: 'usesSpec' })]);
  });

  it('rotate / copy fallback on equipment with a connected run leaves that run end open instead of refusing', () => {
    for (const choice of ['copy', 'rotate']) {
      const result = ok(doc, 'mirror_objects', { objectIds: ['P-101', 'V-101', line], plane, behaviours: { 'P-101': choice } });
      const run = getPiping(result.document).runs[(result.data as Out).created.find((item) => item.kind === 'run')?.id as string];
      expect(run?.start.ref).toBeUndefined();
      expect(run?.end.ref).toMatchObject({ kind: 'nozzle' });
      expect(run?.broken).toBeUndefined();
      expect((result.data as Out).warnings.join()).toContain('left open');
    }
  });
});

describe('naming rules on creation: trays and drawings (S3P-REF-05)', () => {
  it('add_cable_tray takes its mark from the tray rule, create_volume_drawings its name from the drawing rule, retag_objects renames a drawing', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'define_tag_grammar', { class: 'tray', builtin: 'tray', values: { area: 'A1' } });
    doc = apply(doc, 'add_cable_tray', {
      points: [
        [0, 0, 2000],
        [3000, 0, 2000],
      ],
      width: 300,
      height: 100,
      system: 'power',
    });
    expect(Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'tray')?.mark).toBe('CT-A1-001');
    doc = apply(doc, 'define_space', { name: 'AREA-A', kind: 'drawing_volume', box: { min: [-1000, -1000, 0], max: [5000, 1000, 5000] } });
    doc = apply(doc, 'define_view_style', { id: 'plain', rules: [{ filter: { kinds: ['tray'] }, graphic: { outline: true } }] });
    doc = apply(doc, 'define_tag_grammar', { class: 'drawing', builtin: 'drawing', values: { discipline: 'E', type: 'PL' } });
    doc = apply(doc, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'plain', views: ['plan'] });
    const drawing = Object.values(doc.systems?.drawings?.drawings ?? {})[0];
    expect(drawing?.name).toBe('E-PL-0001');
    const renamed = ok(doc, 'retag_objects', { renames: [{ object: 'E-PL-0001', tag: 'E-PL-0009' }], kind: 'drawing' });
    expect(Object.values(renamed.document.systems?.drawings?.drawings ?? {})[0]?.name).toBe('E-PL-0009');
  });
});
