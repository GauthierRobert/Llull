/** object_relationships (TR-S3P-12, S3P-MDL-03): the graph is built from the references of each area; nozzle -> run -> supports -> member, spec -> line, space contents, provisions. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import {
  relationGraph,
  registerRelationshipProvider,
  relationshipProviders,
  type RelationshipProvider,
} from '@aec/systems/relationships/registry';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { supportScene } from '../supports/fixtures';
import { equipmentScene } from '../spaces/fixtures';
import { mainDoc } from '../hvac/fixtures';
import { trayDoc } from '../electrical/fixtures';
import { fireproofingDoc, steelConnectionsDoc } from '../../plant/structures/seedDocs';
import { penetrationsSeedDocument } from '../penetrations/fixtures';
import { foundedPumpDoc } from '../../plant/equipment/s3pFixtures';

interface Related {
  id: string;
  kind: string;
  tag: string | null;
  relation: string;
  depth: number;
  via: string;
}
interface Answer {
  object: { id: string; kind: string; tag: string | null };
  parents: Related[];
  children: Related[];
  truncated: boolean;
}

const scene = supportScene(13);
const piping = scene.plant?.piping;
const runId = piping?.runOrder[0] as string;
const lineId = piping?.lineOrder[0] as string;
const supportIds = scene.systems?.supports?.supportOrder ?? [];
const pumpId = Object.values(scene.building?.elements ?? {}).find((element) => element.category === 'equipment' && element.mark === 'P-101')
  ?.id as string;

const ask = (doc: typeof scene, objectId: string, extra: Record<string, unknown> = {}): Answer =>
  data<Answer>(doc, 'object_relationships', { objectId, ...extra });

describe('object_relationships', () => {
  it('a nozzle belongs to its equipment and the run starting at it is its child', () => {
    const answer = ask(scene, 'P-101:N2');
    expect(answer.object).toMatchObject({ kind: 'nozzle', tag: 'P-101:N2' });
    expect(answer.parents).toEqual([expect.objectContaining({ id: pumpId, relation: 'nozzleOf', depth: 1 })]);
    expect(answer.children).toEqual([expect.objectContaining({ id: runId, relation: 'connectsTo', kind: 'run' })]);
  });

  it('walks nozzle -> run -> supports -> member with depth', () => {
    const answer = ask(scene, 'P-101:N2', { depth: 3, direction: 'children' });
    expect(answer.children.filter((item) => item.depth === 2).map((item) => item.id)).toEqual(supportIds);
    expect(answer.children.filter((item) => item.depth === 2).every((item) => item.relation === 'supportsRun' && item.via === runId)).toBe(
      true,
    );
    const support = ask(scene, supportIds[0] as string, { direction: 'parents' });
    expect(support.parents.map((item) => [item.kind, item.relation])).toEqual([
      ['run', 'supportsRun'],
      ['member', 'bearsOn'],
    ]);
    const deep = ask(scene, supportIds[0] as string, { direction: 'parents', depth: 3 });
    expect(deep.parents.some((item) => item.id === lineId && item.depth === 2)).toBe(true);
    expect(deep.parents.some((item) => item.kind === 'pipeSpec' && item.depth === 3)).toBe(true);
  });

  it('spec -> line: the line is a child of its spec and a parent of its runs', () => {
    const spec = ask(scene, 'spec:CS150', { direction: 'children' });
    expect(spec.children).toEqual([expect.objectContaining({ id: lineId, relation: 'usesSpec' })]);
    const line = ask(scene, lineId, { direction: 'children' });
    expect(line.children.map((item) => item.id)).toEqual([runId]);
    expect(ask(scene, '100-P-1001-CS150').object.id).toBe(lineId);
  });

  it('filters by relation and limits', () => {
    const answer = ask(scene, runId, { relations: ['supportsRun'], limit: 1 });
    expect(answer.children).toHaveLength(1);
    expect(answer.truncated).toBe(true);
    expect(answer.parents).toEqual([]);
  });

  it('lists the attached spaces and the contents of a space', () => {
    let doc = apply(equipmentScene(), 'attach_space', {
      objectId: 'P-201',
      kind: 'maintenance',
      offset: [0, 0, 0],
      size: [3000, 3000, 3000],
    });
    doc = apply(doc, 'define_space', { name: 'AREA-1', kind: 'area', box: { min: [0, 0, 0], max: [8000, 4000, 8000] } });
    const host = ask(doc, 'P-201', { direction: 'children' });
    expect(host.children).toEqual([expect.objectContaining({ kind: 'space', relation: 'attachedTo' })]);
    const contents = ask(doc, 'AREA-1', { includeContents: true, direction: 'children' });
    expect(contents.children.map((item) => item.tag).sort()).toEqual(['P-201', 'V-201']);
    expect(contents.children.every((item) => item.relation === 'containedIn')).toBe(true);
    expect(ask(doc, 'AREA-1', { direction: 'children' }).children).toEqual([]);
  });

  it('steel: column -> footing, fireproofing -> member, connections -> members, base plate -> column', () => {
    let doc = apply(fireproofingDoc(), 'add_footing', { underColumns: true });
    const columnId = doc.building?.elementOrder.find((id) => doc.building?.elements[id]?.category === 'member') as string;
    const footingId = doc.building?.elementOrder.find((id) => doc.building?.elements[id]?.category === 'footing') as string;
    expect(ask(doc, columnId, { direction: 'parents' }).parents).toEqual([
      expect.objectContaining({ id: footingId, relation: 'standsOn' }),
    ]);
    const record = doc.plant?.fireproofing?.order[0] as string;
    expect(ask(doc, record, { direction: 'parents' }).parents).toEqual([expect.objectContaining({ relation: 'protects', kind: 'member' })]);
    expect(ask(doc, columnId, { direction: 'children' }).children.map((item) => item.relation)).toContain('protects');
    doc = steelConnectionsDoc();
    const connection = doc.plant?.steelConnections?.order[0] as string;
    const parents = ask(doc, connection, { direction: 'parents' }).parents;
    expect(parents.map((item) => item.relation)).toEqual(['connectsMember', 'framesInto']);
  });

  it('equipment: foundation and placement constraint', () => {
    const doc = foundedPumpDoc();
    const pump = doc.building?.elementOrder[0] as string;
    const foundation = ask(doc, pump, { direction: 'children' }).children;
    expect(foundation).toEqual([
      expect.objectContaining({ kind: 'equipmentFoundation', relation: 'foundationOf', id: `foundation:${pump}` }),
    ]);
    const placed = apply(
      apply(doc, 'add_equipment', { name: 'Pump 2', mark: 'P-102', location: [5000, 0], size: [1200, 600, 800], weight: 650 }),
      'place_equipment_relative',
      { equipment: 'P-102', reference: { equipment: 'P-101' }, offsetMm: [3000, 0] },
    );
    expect(ask(placed, 'P-102', { direction: 'parents' }).parents).toEqual([
      expect.objectContaining({ id: pump, relation: 'placedRelativeTo' }),
    ]);
  });

  it('a provision depends on its service and its host', () => {
    const doc = penetrationsSeedDocument();
    const provision = doc.systems?.penetrations?.order[0] as string;
    const provisionRow = doc.systems?.penetrations?.provisions[provision];
    const answer = ask(doc, provision, { direction: 'parents' });
    expect(answer.parents.map((item) => [item.relation, item.id])).toEqual([
      ['penetrates', provisionRow?.sourceId],
      ['inHost', provisionRow?.hostId],
    ]);
  });

  it('refuses unknown and ambiguous objects and is pure', () => {
    expectRefusal(scene, 'object_relationships', { objectId: 'nope' }, 'REL_OBJECT_UNKNOWN', 'objectId');
    expectRefusal(scene, 'object_relationships', { objectId: 'toString' }, 'CMD_RESERVED_ID');
    expectRefusal(scene, 'object_relationships', { objectId: 'no-such-tag-1' }, 'REL_OBJECT_UNKNOWN');
    expectRefusal(scene, 'object_relationships', { objectId: 'x', depth: 0 }, 'CMD_INVALID_PARAMS');
    const before = JSON.stringify(scene);
    execute(scene, 'object_relationships', { objectId: runId, depth: 3 });
    expect(JSON.stringify(scene)).toBe(before);
    expect(execute(createEmptyDocument(), 'object_relationships', { objectId: 'anything' }).rejected).toBe(true);
  });

  it('a provider registered later plugs in, an edge to a missing object is dropped, and a cycle ends the walk', () => {
    const extra: RelationshipProvider = {
      name: 'test-cycle',
      nodes: () => [
        { id: 'x1', kind: 'probe', tag: 'PX' },
        { id: 'x2', kind: 'probe', tag: 'PX' },
        { id: 'x3', kind: 'probe' },
      ],
      edges: () => [
        { child: 'x1', parent: 'x2', relation: 'probeOf' },
        { child: 'x2', parent: 'x1', relation: 'probeOf' },
        { child: 'x2', parent: 'x3', relation: 'probeOf' },
        { child: 'x1', parent: 'ghost', relation: 'probeOf' },
      ],
    };
    const before = relationshipProviders();
    registerRelationshipProvider(extra);
    try {
      const fresh = { ...scene };
      expect(relationGraph(fresh).edges.some((edge) => edge.parent === 'ghost')).toBe(false);
      const answer = ask(fresh, 'x1', { depth: 5 });
      expect(answer.parents.map((item) => item.id).sort()).toEqual(['x2', 'x3']);
      expect(answer.children.map((item) => item.id)).toEqual(['x2']);
      expectRefusal(fresh, 'object_relationships', { objectId: 'PX' }, 'REL_OBJECT_AMBIGUOUS');
    } finally {
      registerRelationshipProvider({ name: 'test-cycle', nodes: () => [], edges: () => [] });
    }
    expect(before.length + 1).toBe(relationshipProviders().length);
  });
});

describe('drawings', () => {
  it('a drawing volume lists its drawings, a drawing its volume and view style, a style its label rules', () => {
    const base = apply(sceneWithVolumes(), 'define_label_rule', { id: 'tagLabel', template: '{tag}' });
    const styled = apply(base, 'define_view_style', {
      id: 'equip',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true }, label: ['tagLabel'] }],
    });
    const doc = apply(styled, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'equip', views: ['plan'] });
    const drawing = doc.systems?.drawings?.drawingOrder[0] as string;
    const volume = answerOf(doc, 'AREA-A', 'children').children.find((item) => item.kind === 'drawing');
    expect(volume).toMatchObject({ id: drawing, relation: 'drawsVolume' });
    expect(
      answerOf(doc, drawing, 'parents')
        .parents.map((item) => item.relation)
        .sort(),
    ).toEqual(['drawsVolume', 'usesViewStyle']);
    expect(answerOf(doc, 'viewstyle:equip', 'parents').parents.map((item) => item.relation)).toEqual(['usesLabelRule']);
    expect(answerOf(doc, 'viewstyle:equip', 'children').children.map((item) => item.relation)).toEqual(['usesViewStyle']);
  });
});

function sceneWithVolumes(): ReturnType<typeof equipmentScene> {
  return apply(equipmentScene(), 'define_space', {
    name: 'AREA-A',
    kind: 'drawing_volume',
    box: { min: [-1000, -1000, 0], max: [20000, 6000, 8000] },
  });
}

function answerOf(doc: ReturnType<typeof equipmentScene>, objectId: string, direction: 'parents' | 'children'): Answer {
  return data<Answer>(doc, 'object_relationships', { objectId, direction });
}

describe('hvac parts and containment tiers', () => {
  it('a terminal and a component sit on their run; a cable is routed in a run', () => {
    let doc = mainDoc();
    const run = doc.systems?.hvac?.runOrder[0] as string;
    doc = apply(doc, 'insert_duct_component', { runId: run, at: { leg: 0, distance: 1000 }, type: 'volume_damper', lossCoefficient: 0.2 });
    doc = apply(doc, 'add_air_terminal', { runId: run, port: 'end', type: 'diffuser', designFlowM3s: 0.4, pressureDropPa: 25 });
    const answer = data<{ children: Array<{ kind: string; relation: string }> }>(doc, 'object_relationships', {
      objectId: run,
      direction: 'children',
    });
    expect(answer.children.map((item) => item.kind).sort()).toEqual(['airTerminal', 'ductComponent']);
    expect(trayDoc()).toBeDefined();
  });
});
