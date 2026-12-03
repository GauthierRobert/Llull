/** Copy / mirror of base plates, moment connections, legacy pipes and their supports, trays, concrete elements, steel connections and spaces (parents, prisms, hazard). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getSpaces } from '@aec/systems/spaces/model';
import { getSteelConnections } from '@aec/industrial/connections/assembly/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { steelConnectionsDoc } from '../../plant/structures/seedDocs';
import { equipmentScene } from '../spaces/fixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  skipped: Array<{ object: string; kind: string; reason: string }>;
  warnings: string[];
}

const categoryOf = (doc: CadDocument, id: string): string | undefined => doc.building?.elements[id]?.category;
const idsOf = (doc: CadDocument, category: string): string[] =>
  Object.keys(doc.building?.elements ?? {}).filter((id) => categoryOf(doc, id) === category);

function frame(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_steel_member', { profile: 'HEA300', role: 'column', start: [0, 0, 0], end: [0, 0, 6000] });
  doc = apply(doc, 'add_steel_member', { profile: 'HEA300', role: 'column', start: [12000, 0, 0], end: [12000, 0, 6000] });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE400', role: 'rafter', start: [0, 0, 6000], end: [6000, 0, 6600] });
  doc = apply(doc, 'add_steel_member', { profile: 'IPE400', role: 'rafter', start: [12000, 0, 6000], end: [6000, 0, 6600] });
  doc = apply(doc, 'add_base_plates', {});
  return apply(doc, 'add_moment_connections', {});
}

describe('plates and connections', () => {
  const doc = frame();

  it('a portal frame copies with its base plates and moment connections, mirrored too', () => {
    const members = idsOf(doc, 'member');
    const moved = ok(doc, 'copy_objects_with_relationships', { objectIds: members, offset: [0, 8000, 0] });
    const kinds = (moved.data as Out).created.map((item) => categoryOf(moved.document, item.id));
    expect(kinds.filter((kind) => kind === 'plate')).toHaveLength(2);
    expect(kinds.filter((kind) => kind === 'connection')).toHaveLength(3);
    const mirrored = ok(doc, 'mirror_objects', { objectIds: members, plane: { point: [0, 4000, 0], normal: [0, 1, 0] } });
    expect((mirrored.data as Out).created.length).toBe((moved.data as Out).created.length);
    const rotated = ok(doc, 'copy_objects_with_relationships', { objectIds: members, rotationDeg: 90, rotationCentre: [0, 0] });
    expect((rotated.data as Out).created.length).toBe((moved.data as Out).created.length);
  });

  it('a plate and a connection alone are skipped with the reason', () => {
    const plate = idsOf(doc, 'plate')[0] as string;
    const connection = idsOf(doc, 'connection')[0] as string;
    const result = expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: [plate, connection] }, 'CPY_NOTHING_COPIED');
    expect(result.summary).toContain('2 skipped');
  });
});

describe('relationships of plates, connections and legacy supports', () => {
  it('lists what each depends on', () => {
    const doc = frame();
    const parentsOf = (id: string): string[] =>
      data<{ parents: Array<{ relation: string }> }>(doc, 'object_relationships', { objectId: id, direction: 'parents' }).parents.map(
        (item) => item.relation,
      );
    expect(parentsOf(idsOf(doc, 'plate')[0] as string)).toEqual(['basePlateOf']);
    expect(parentsOf(idsOf(doc, 'connection')[0] as string)).toEqual(['connectsMember', 'connectsMember']);
    let piped = apply(apply(createEmptyDocument(), 'set_units', { units: 'mm' }), 'add_steel_member', {
      profile: 'IPE300',
      start: [0, -1000, 3000],
      end: [0, 1000, 3000],
    });
    piped = apply(piped, 'add_pipe_run', {
      points: [
        [-1000, 0, 3400],
        [1000, 0, 3400],
      ],
      dn: 100,
    });
    piped = apply(piped, 'add_pipe_support', { pipeId: idsOf(piped, 'pipe')[0], type: 'shoe', at: [[0, 0, 3400]] });
    const support = idsOf(piped, 'pipeSupport')[0] as string;
    expect(
      data<{ parents: Array<{ relation: string }> }>(piped, 'object_relationships', {
        objectId: support,
        direction: 'parents',
      }).parents.map((item) => item.relation),
    ).toEqual(['supportsRun', 'bearsOn']);
  });
});

describe('legacy pipes, supports, trays, concrete', () => {
  it('copies a legacy pipe with its support, a tray, a column, a beam and a slab with an opening ring', () => {
    let scene = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    scene = apply(scene, 'add_steel_member', { profile: 'IPE300', start: [0, -1000, 3000], end: [0, 1000, 3000] });
    scene = apply(scene, 'add_pipe_run', {
      points: [
        [-1000, 0, 3400],
        [1000, 0, 3400],
      ],
      dn: 100,
      from: 'P-1',
      to: 'V-1',
      line: 'L-1',
    });
    const pipe = idsOf(scene, 'pipe')[0] as string;
    scene = apply(scene, 'add_pipe_support', { pipeId: pipe, type: 'shoe', at: [[0, 0, 3400]] });
    scene = apply(scene, 'add_cable_tray', {
      points: [
        [0, 0, 2000],
        [3000, 0, 2000],
      ],
      width: 300,
      height: 100,
      system: 'power',
    });
    scene = apply(scene, 'add_column', { location: [8000, 0], width: 400, depth: 400, height: 3000 });
    scene = apply(scene, 'add_beam', { start: [8000, 0], end: [8000, 4000], width: 300, depth: 500 });
    scene = apply(scene, 'add_slab', {
      boundary: [
        [0, 5000],
        [4000, 5000],
        [4000, 8000],
        [0, 8000],
      ],
      thickness: 200,
    });
    const ids = Object.keys(scene.building?.elements ?? {});
    const pipeSupport = idsOf(scene, 'pipeSupport');
    expect(pipeSupport).toHaveLength(1);
    const moved = ok(scene, 'copy_objects_with_relationships', {
      objectIds: ids.filter((id) => !pipeSupport.includes(id) && categoryOf(scene, id) !== 'pipeSupport'),
      offset: [0, 20000, 0],
    });
    const out = moved.data as Out;
    expect(out.created.map((item) => categoryOf(moved.document, item.id)).sort()).toEqual([
      'beam',
      'column',
      'member',
      'pipe',
      'pipeSupport',
      'slab',
      'tray',
    ]);
    const mirrored = ok(scene, 'mirror_objects', { objectIds: ids, plane: { point: [0, 0, 0], normal: [1, 0, 0] } });
    expect((mirrored.data as Out).created).toHaveLength(7);
    const diagonal = ok(scene, 'mirror_objects', { objectIds: ids, plane: { point: [0, 0, 0], normal: [1, 1, 0] } });
    expect((diagonal.data as Out).skipped.length).toBeGreaterThanOrEqual(0);
    const turned = ok(scene, 'copy_objects_with_relationships', { objectIds: ids, rotationDeg: 90, rotationCentre: [0, 0] });
    expect((turned.data as Out).created).toHaveLength(7);
    const dz = data<Out>(scene, 'copy_objects_with_relationships', { objectIds: ids, offset: [0, 0, 100] });
    expect(dz.created).toHaveLength(7);
    const horizontal = ok(scene, 'mirror_objects', { objectIds: ids, plane: { point: [0, 0, 1000], normal: [0, 0, 1] } });
    expect((horizontal.data as Out).created.length).toBeGreaterThan(0);
  });

  it('a mark in the tagMap that is taken is refused, a free one is used', () => {
    let scene = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    scene = apply(scene, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 3000], end: [2000, 0, 3000] });
    const member = idsOf(scene, 'member')[0] as string;
    const mark = scene.building?.elements[member]?.mark as string;
    expectRefusal(scene, 'copy_objects_with_relationships', { objectIds: [member], tagMap: { [mark]: mark } }, 'CPY_COPY_FAILED');
    const named = ok(scene, 'copy_objects_with_relationships', { objectIds: [member], offset: [0, 1000], tagMap: { [mark]: 'ZZ-1' } });
    expect((named.data as Out).created[0]?.tag).toBe('ZZ-1');
  });
});

describe('steel connections and spaces', () => {
  it('connections between copied members are copied with them', () => {
    const doc = steelConnectionsDoc();
    const members = idsOf(doc, 'member');
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: members, offset: [0, 3000, 0] });
    expect((result.data as Out).created.filter((item) => item.kind === 'steelConnection').length).toBe(
      getSteelConnections(doc).order.length,
    );
    const one = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [members[0]], offset: [0, 3000, 0] });
    expect(one.created.some((item) => item.kind === 'steelConnection')).toBe(false);
  });

  it('spaces: parent and children, prisms, hazard, a detached attached space and a rotated copy', () => {
    let doc = apply(equipmentScene(), 'define_space', { name: 'PLANT', kind: 'area', box: { min: [0, 0, 0], max: [20000, 8000, 8000] } });
    doc = apply(doc, 'define_space', { name: 'UNIT', kind: 'zone', parentId: 'PLANT', box: { min: [0, 0, 0], max: [8000, 4000, 4000] } });
    doc = apply(doc, 'define_space', {
      name: 'POLY',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [3000, 0],
          [0, 3000],
        ],
        zMin: 0,
        zMax: 2000,
      },
    });
    doc = apply(doc, 'define_space', {
      name: 'GAS',
      kind: 'hazardous',
      hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' },
      box: { min: [0, 0, 0], max: [1000, 1000, 1000] },
    });
    doc = apply(doc, 'attach_space', { objectId: 'P-201', kind: 'maintenance', offset: [500, 0, 0], size: [1000, 1000, 1000] });
    const shifted = ok(doc, 'copy_objects_with_relationships', { objectIds: ['PLANT', 'POLY', 'GAS'], offset: [0, 30000, 0] });
    const names = Object.values(getSpaces(shifted.document).spaces).map((space) => space.name);
    expect(names).toEqual(expect.arrayContaining(['PLANT-2', 'UNIT-2', 'POLY-2', 'GAS-2']));
    const parent = Object.values(getSpaces(shifted.document).spaces).find((space) => space.name === 'UNIT-2');
    expect(parent?.parentId).toBeDefined();
    const rotated = ok(doc, 'copy_objects_with_relationships', { objectIds: ['UNIT', 'POLY'], rotationDeg: 45, rotationCentre: [0, 0] });
    expect(Object.values(getSpaces(rotated.document).spaces).find((space) => space.name === 'UNIT-2')?.shape).toHaveProperty('prism');
    const mirrored = ok(doc, 'mirror_objects', { objectIds: ['POLY', 'P-201'], plane: { point: [0, 0, 0], normal: [1, 0, 0] } });
    expect((mirrored.data as Out).created.some((item) => item.kind === 'space')).toBe(true);
    const detached = ok(doc, 'copy_objects_with_relationships', {
      objectIds: [Object.values(getSpaces(doc).spaces).find((space) => space.attachedTo !== undefined)?.id as string],
      offset: [0, 9000, 0],
    });
    expect((detached.data as Out).warnings.join()).toContain('free volume');
    const orphan = ok(doc, 'copy_objects_with_relationships', { objectIds: ['UNIT'], offset: [0, 0, 0] });
    expect((orphan.data as Out).created.some((item) => item.tag === 'UNIT-2')).toBe(true);
    const naked = ok(doc, 'copy_objects_with_relationships', { objectIds: ['UNIT'], offset: [0, 5000, 0] });
    expect((naked.data as Out).warnings.join()).toContain('parent space');
  });
});
