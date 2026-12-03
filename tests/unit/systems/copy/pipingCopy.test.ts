/** Copy of piping beyond the plan: branches, tie-in ends, spec maps, insulated lines, equipment levels, behaviours, supports by reference; relationships of branches and tie-ins. */
import { describe, expect, it } from 'vitest';
import type { PipeLine } from '@aec/plant/types';
import { getPiping } from '@aec/plant/piping/model';
import { getSupports } from '@aec/systems/supports/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { headerScene, routedPumpToVesselWithTee, rteJson } from '../../plant/piping/rteFixtures';
import { assemblyDoc, placementDoc } from '../../plant/equipment/s3pFixtures';
import { supportScene } from '../supports/fixtures';
import { routedDoc } from '../electrical/fixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  skipped: Array<{ object: string; kind: string; reason: string }>;
  warnings: string[];
  openConnections: Array<{ relation: string; direction: string }>;
}
interface Related {
  id: string;
  kind: string;
  relation: string;
}

describe('branches and tie-ins', () => {
  const tee = routedPumpToVesselWithTee();

  it('a header copies with its branch run: the branch start is re-targeted to the copied branch point', () => {
    const result = ok(tee.doc, 'copy_objects_with_relationships', {
      objectIds: [tee.runId, tee.branchRunId],
      offset: [0, 0, 0],
      tagMap: {},
    });
    const piping = getPiping(result.document);
    const header = piping.runs[(result.data as Out).created.find((item) => item.from === tee.runId)?.id as string];
    const branch = piping.runs[(result.data as Out).created.find((item) => item.from === tee.branchRunId)?.id as string];
    expect(header?.branches?.[0]?.branchRunId).toBe(branch?.id);
    expect(branch?.start.ref).toMatchObject({ kind: 'branch', runId: header?.id });
  });

  it('a branch alone is left open at its header and the run is named in the open connection', () => {
    const out = data<Out>(tee.doc, 'copy_objects_with_relationships', { objectIds: [tee.branchRunId], offset: [0, 0, 0] });
    expect(out.warnings.join()).toContain('left open');
    expect(out.openConnections.some((item) => item.relation === 'branchesFrom')).toBe(true);
  });

  it('relationships walk branches, tie-ins and run ends', () => {
    const branch = data<{ parents: Related[] }>(tee.doc, 'object_relationships', { objectId: tee.branchRunId, direction: 'parents' });
    expect(branch.parents.map((item) => item.relation)).toContain('branchesFrom');
    const header = headerScene();
    const run = data<{ parents: Related[] }>(header.doc, 'object_relationships', { objectId: header.headerId, direction: 'parents' });
    expect(
      run.parents
        .filter((item) => item.kind === 'tieIn')
        .map((item) => item.id)
        .sort(),
    ).toEqual([header.tieA, header.tieB].sort());
  });

  it('a header between tie-ins copies with open ends (the tie-ins stay behind)', () => {
    const header = headerScene();
    const out = data<Out>(header.doc, 'copy_objects_with_relationships', { objectIds: [header.headerId], offset: [0, 5000, 0] });
    expect(out.created.map((item) => item.kind).sort()).toEqual(['line', 'run']);
    expect(out.warnings.filter((warning) => warning.includes('left open'))).toHaveLength(2);
  });
});

describe('spec pins and spec breaks of a copy', () => {
  it('a copy keeps the pin of its line and of a spec-break run, maps the spec of a break through specMap and drops that pin', () => {
    const { doc: base, headerId, lineId } = headerScene();
    const withSpecs = ['CS150X', 'CS150Y'].reduce(
      (current, id) => apply(current, 'import_pipe_spec', { spec: { ...rteJson('spec_cs150.json'), id } }),
      base,
    );
    const piping = getPiping(withSpecs);
    const line = piping.lines[lineId] as PipeLine;
    const pinned = {
      ...withSpecs,
      plant: { ...withSpecs.plant, piping: { ...piping, lines: { ...piping.lines, [lineId]: { ...line, specRevision: 1 } } } },
    };
    const broken = apply(pinned, 'set_run_spec', { runId: headerId, spec: 'CS150X', revision: 1 });
    expect(getPiping(broken).lines[lineId]?.specRevision).toBe(1);
    const same = ok(broken, 'copy_objects_with_relationships', { objectIds: [headerId], offset: [0, 5000, 0] });
    const sameRun = getPiping(same.document).runs[(same.data as Out).created.find((item) => item.kind === 'run')?.id as string];
    const sameLine = getPiping(same.document).lines[sameRun?.lineId as string];
    expect(sameRun).toMatchObject({ spec: 'CS150X', specRevision: 1 });
    expect(sameLine?.specRevision).toBe(1);
    const mapped = ok(broken, 'copy_objects_with_relationships', {
      objectIds: [headerId],
      offset: [0, 5000, 0],
      specMap: { CS150X: 'CS150Y', CS150: 'CS150Y' },
    });
    const mappedRun = getPiping(mapped.document).runs[(mapped.data as Out).created.find((item) => item.kind === 'run')?.id as string];
    expect(mappedRun?.spec).toBe('CS150Y');
    expect(mappedRun?.specRevision).toBeUndefined();
    expect(getPiping(mapped.document).lines[mappedRun?.lineId as string]?.specRevision).toBeUndefined();
  });
});

describe('lines', () => {
  it('a spec map to an unknown spec fails the copy; one to the same spec works; the line number follows the next sequence', () => {
    const { doc, headerId } = headerScene();
    expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: [headerId], specMap: { CS150: 'NOSPEC' } }, 'CPY_COPY_FAILED');
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: [headerId], offset: [0, 5000], specMap: { CS150: 'CS150' } });
    const lines = getPiping(result.document).lineOrder.map((id) => getPiping(result.document).lines[id]?.lineNumber);
    expect(lines).toEqual(['150-P-2001-CS150', '150-P-2002-CS150']);
  });

  it('an explicit line number from the tagMap, in use, is refused', () => {
    const { doc, headerId } = headerScene();
    expectRefusal(
      doc,
      'copy_objects_with_relationships',
      { objectIds: [headerId], tagMap: { '150-P-2001-CS150': '150-P-2001-CS150' } },
      'CPY_COPY_FAILED',
    );
    const named = ok(doc, 'copy_objects_with_relationships', {
      objectIds: [headerId],
      offset: [0, 5000],
      tagMap: { '150-P-2001-CS150': '150-P-7000-CS150' },
    });
    expect((named.data as Out & { newTags: string[] }).newTags).toContain('150-P-7000-CS150');
  });

  it('an insulated line keeps its insulation record and heat tracing, and a line naming rule gives the number', () => {
    const { doc, headerId, lineId } = headerScene();
    const traced = apply(
      apply(doc, 'update_pipeline', { lineId, insulation: { code: 'H', thickness: 40 }, designTempC: 100 }),
      'set_heat_tracing',
      { lineId, type: 'electric', tracers: 1 },
    );
    const result = ok(traced, 'copy_objects_with_relationships', { objectIds: [headerId], offset: [0, 5000] });
    const copy = getPiping(result.document).lines[(result.data as Out).created.find((item) => item.kind === 'line')?.id as string];
    expect(copy?.insulation?.thicknessMm).toBe(40);
    expect(copy?.tracing?.type).toBe('electric');
    const ruled = apply(traced, 'define_tag_grammar', { class: 'line', builtin: 'lineNumber' });
    const named = ok(ruled, 'copy_objects_with_relationships', { objectIds: [headerId], offset: [0, 5000] });
    // the insulated number 150-P-2001-CS150-H40 is off the grammar: the count starts at 1 among the numbers that fit it
    expect((named.data as Out & { newTags: string[] }).newTags).toEqual(['150-P-1-CS150']);
  });
});

describe('equipment placement of copies', () => {
  it('equipment moves vertically only to a level at the shifted elevation; behaviours skip; a tag that does not fit is refused', () => {
    const doc = apply(assemblyDoc(), 'add_level', { name: 'Deck', elevation: 3000, height: 3000 });
    const up = ok(doc, 'copy_objects_with_relationships', { objectIds: ['P-1'], offset: [0, 2000, 3000] });
    const level = up.document.building?.elements[(up.data as Out).created[0]?.id as string];
    expect(level && 'levelId' in level ? up.document.building?.levels[level.levelId]?.elevation : undefined).toBe(3000);
    const none = expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: ['P-1'], offset: [0, 0, 777] }, 'CPY_NOTHING_COPIED');
    expect(none.summary).toContain('1 skipped');
    const skipped = ok(doc, 'mirror_objects', {
      objectIds: ['P-1', 'M-1'],
      plane: { point: [0, 0, 0], normal: [1, 0, 0] },
      behaviours: { 'P-1': 'skip', 'M-1': 'copy' },
    });
    expect((skipped.data as Out).skipped).toEqual([expect.objectContaining({ object: 'P-1', reason: 'behaviour skip' })]);
  });

  it('a placement constraint to a member or a port is retargeted with its copy', () => {
    let doc = placementDoc();
    doc = apply(doc, 'add_nozzle', {
      equipment: 'A-1',
      mark: 'N1',
      dn: 100,
      rating: 'CL150',
      location: { on: 'free', position: [500, 0, 400], direction: [1, 0, 0] },
      projection: 100,
    });
    doc = apply(doc, 'add_equipment', { name: 'C', mark: 'C-1', location: [20000, 0], size: [800, 800, 800], weight: 10 });
    doc = apply(doc, 'place_equipment_relative', { equipment: 'C-1', reference: { port: 'A-1:N1' }, alongPortMm: 1500 });
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['A-1', 'C-1'], offset: [0, 6000, 0] });
    const constraints = result.document.systems?.placement?.constraints ?? {};
    expect(Object.values(constraints).filter((constraint) => constraint.reference.kind === 'port')).toHaveLength(2);
    const relationships = data<{ parents: Related[] }>(doc, 'object_relationships', { objectId: 'C-1', direction: 'parents' });
    expect(relationships.parents[0]?.relation).toBe('placedRelativeTo');
  });
});

describe('supports by reference', () => {
  it('an elevation reference moves with the copy', () => {
    const scene = supportScene(11);
    const line = '100-P-1001-CS150';
    const catalog = supportScene(12);
    const placed = apply(catalog, 'place_supports', {
      line,
      assemblyId: 'RH-1',
      spacing: 4000,
      reference: { kind: 'elevation', elevationMm: 5000 },
    });
    const supports = getSupports(placed);
    const withReference = supports.supportOrder.find((id) => supports.supports[id]?.reference !== undefined) as string;
    const run = supports.supports[withReference]?.runId as string;
    const result = ok(placed, 'copy_objects_with_relationships', { objectIds: [run], offset: [0, 0, 100] });
    const copies = getSupports(result.document);
    expect(
      Object.values(copies.supports).filter((support) => support.reference?.kind === 'elevation' && support.reference.elevationMm === 5100),
    ).toHaveLength(Object.values(supports.supports).filter((support) => support.reference !== undefined).length);
    expect(scene).toBeDefined();
  });
});

describe('supports by plane and level', () => {
  it('a plane or level reference is kept by the copy', () => {
    const catalog = apply(supportScene(12), 'add_elevation_plane', { name: 'TOS', elevationMm: 5000 });
    const placed = apply(catalog, 'place_supports', {
      line: '100-P-1001-CS150',
      assemblyId: 'RH-1',
      spacing: 4000,
      reference: { kind: 'plane', plane: 'TOS' },
    });
    const supports = getSupports(placed);
    const run = supports.supports[supports.supportOrder[0] as string]?.runId as string;
    const result = ok(placed, 'copy_objects_with_relationships', { objectIds: [run], offset: [0, 0, 0] });
    expect(Object.values(getSupports(result.document).supports).filter((support) => support.reference?.kind === 'plane').length).toBe(
      2 * Object.values(supports.supports).filter((support) => support.reference?.kind === 'plane').length,
    );
  });
});

describe('cables and electrical relationships', () => {
  it('a cable terminates at its equipment and is routed in the runs', () => {
    const doc = routedDoc();
    const cable = doc.systems?.electrical?.cableOrder[0] as string;
    const answer = data<{ parents: Related[] }>(doc, 'object_relationships', { objectId: cable, direction: 'parents' });
    expect(answer.parents.map((item) => item.relation)).toEqual(expect.arrayContaining(['terminatesAt', 'routedIn']));
  });
});

describe('line text, closures and naming notes', () => {
  it('the from / to text of a copied line follows the copied equipment tags; a naming rule that cannot be applied is named and the default tag is used', () => {
    const tee = routedPumpToVesselWithTee();
    const line = Object.values(getPiping(tee.doc).lines)[0];
    expect(line?.from).toBe('P-101:N2');
    const both = ok(tee.doc, 'copy_objects_with_relationships', {
      objectIds: ['P-101', 'V-101', tee.runId, tee.branchRunId],
      offset: [0, 9000, 0],
      tagMap: { 'P-101': 'P-102', 'V-101': 'V-102' },
    });
    const lines = getPiping(both.document);
    expect(Object.values(lines.lines).map((item) => item.from)).toEqual(['P-101:N2', 'P-102:N2']);
    expect(Object.keys(lines.runs)).toHaveLength(4);
    const unusable = apply(tee.doc, 'define_tag_grammar', {
      class: 'equipment',
      id: 'eqx',
      segments: [
        { kind: 'enum', name: 'e', values: ['Q'] },
        { kind: 'number', name: 'n' },
      ],
    });
    const noted = ok(unusable, 'copy_objects_with_relationships', { objectIds: ['P-101'], offset: [0, 9000, 0] });
    expect((noted.data as Out).warnings.join()).toContain('default tag used');
  });
});
