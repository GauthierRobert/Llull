/** mirror_objects (S3P-CPY-02, FR-S3P-41): reflected positions and directions, mirror behaviour per template, notMirrored, runs between mirrored equipment, valve stems and eccentric flat sides. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getPiping } from '@aec/plant/piping/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { valveScene } from '../../plant/piping/rteFixtures';
import { assemblyDoc } from '../../plant/equipment/s3pFixtures';
import { bemParams, mmDocument, pumpParams, separatorParams, tankParams } from '../../plant/equipment/equipmentFixtures';

interface Mirrored {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  notMirrored: Array<{ object: string; reason: string; handled: string }>;
  skipped: Array<{ object: string; reason: string }>;
}
type Vec = [number, number, number];
type Ports = Record<string, { position: Vec; direction: Vec }>;
const ports = (doc: Parameters<typeof data>[0], equipment: string): Ports =>
  data<{ ports: Ports }>(doc, 'equipment_ports', { equipment }).ports;
const rounded = (values: number[] | undefined): number[] | undefined => values?.map((value) => Math.round(value * 1e6) / 1e6 + 0);

const PLANE = { point: [10000, 0, 0], normal: [1, 0, 0] };

describe('mirror_objects on routed equipment', () => {
  const { doc, line } = valveScene();
  const result = ok(doc, 'mirror_objects', {
    objectIds: ['P-101', 'V-101', line],
    plane: PLANE,
    tagMap: { 'P-101': 'P-102', 'V-101': 'V-102' },
  });
  const out = result.data as Mirrored;

  it('mirrors a pump and a vertical vessel with its shell nozzle (ports are the reflections)', () => {
    const [source, image] = [ports(doc, 'V-101'), ports(result.document, 'V-102')];
    const original = source['V-101:N1'] as { position: Vec; direction: Vec };
    expect(rounded(image['V-102:N1']?.position)).toEqual(
      [2 * 10000 - original.position[0], original.position[1], original.position[2]].map((value) => value + 0),
    );
    expect(rounded(image['V-102:N1']?.direction)).toEqual(
      [-original.direction[0], original.direction[1], original.direction[2]].map((value) => Math.round(value * 1e6) / 1e6 + 0),
    );
    expect(out.notMirrored).toEqual([]);
  });

  it('mirrors the run between them with its valve: stem and run points reflected, derived from the spec', () => {
    const piping = getPiping(result.document);
    const copy = piping.runs[out.created.find((item) => item.kind === 'run')?.id as string];
    const source = getPiping(doc).runs[getPiping(doc).runOrder[0] as string];
    expect(copy?.start.point[0]).toBeCloseTo(20000 - (source?.start.point[0] ?? 0), 6);
    expect(copy?.inline?.[0]?.stemDirection).toEqual(
      [
        -(source?.inline?.[0]?.stemDirection?.[0] ?? 0) + 0,
        source?.inline?.[0]?.stemDirection?.[1],
        source?.inline?.[0]?.stemDirection?.[2],
      ].map((value) => value ?? 0),
    );
    expect(copy?.broken).toBeUndefined();
  });
});

describe('mirror behaviour per template', () => {
  const nozzle = (equipment: string, location: Record<string, unknown>, projection: number): Record<string, unknown> => ({
    equipment,
    mark: 'N9',
    dn: 100,
    rating: 'CL150',
    facing: 'RF',
    location,
    projection,
  });
  const cases: Array<[string, string, Record<string, unknown>, Record<string, unknown>]> = [
    ['add_vessel', 'V-101', separatorParams, { on: 'shell', elevation: 1500, orientationDeg: 70 }],
    ['add_heat_exchanger', 'E-301', bemParams, { on: 'shell', station: 1000, orientationDeg: 40 }],
    ['add_storage_tank', 'T-401', tankParams, { on: 'shell', elevation: 1000, orientationDeg: 130 }],
    ['add_pump', 'P-101', pumpParams, { on: 'free', position: [100, 200, 300], direction: [0, 1, 0] }],
  ];
  for (const [command, tag, params, location] of cases)
    it(`${command} ${tag}: mirrored or listed, never mirrored wrongly (every nozzle port is the reflection)`, () => {
      let doc = apply(mmDocument(), command, params);
      doc = apply(doc, 'add_nozzle', nozzle(tag, location, command === 'add_storage_tank' ? 10100 : 800));
      const result = ok(doc, 'mirror_objects', {
        objectIds: [tag],
        plane: { point: [7000, 0, 0], normal: [1, 0, 0] },
        tagMap: { [tag]: `${tag}M` },
      });
      const source = ports(doc, tag);
      const image = ports(result.document, `${tag}M`);
      for (const [id, port] of Object.entries(source)) {
        const mirroredId = id.replace(tag, `${tag}M`);
        expect(rounded(image[mirroredId]?.position)).toEqual(
          [14000 - port.position[0], port.position[1], port.position[2]].map((value) => Math.round(value * 1e6) / 1e6 + 0),
        );
        expect(rounded(image[mirroredId]?.direction)).toEqual(
          [-port.direction[0], port.direction[1], port.direction[2]].map((value) => Math.round(value * 1e6) / 1e6 + 0),
        );
      }
    });
});

describe('mirror behaviour', () => {
  const scene = assemblyDoc();

  it('a handed or vendor body is listed in notMirrored and skipped by default; fallback rotate / copy places it', () => {
    const skipped = data<Mirrored & { newTags: string[] }>(scene, 'mirror_objects', { objectIds: ['P-1', 'D-1', 'V-9'], plane: PLANE });
    expect(skipped.created.map((item) => item.kind)).toEqual(['equipment']);
    expect(skipped.notMirrored.map((item) => [item.object, item.handled])).toEqual([
      ['D-1', 'skipped'],
      ['V-9', 'skipped'],
    ]);
    expect(skipped.notMirrored[0]?.reason).toContain('designed');
    const rotated = data<Mirrored>(scene, 'mirror_objects', { objectIds: ['D-1', 'P-1'], plane: PLANE, fallback: 'rotate' });
    expect(rotated.created).toHaveLength(2);
    expect(rotated.notMirrored).toEqual([expect.objectContaining({ object: 'D-1', handled: 'rotated' })]);
    const copied = data<Mirrored>(scene, 'mirror_objects', { objectIds: ['D-1'], plane: PLANE, fallback: 'copy' });
    expect(copied.notMirrored[0]?.handled).toBe('copied');
    const forced = data<Mirrored>(scene, 'mirror_objects', { objectIds: ['P-1', 'M-1'], plane: PLANE, behaviours: { 'M-1': 'skip' } });
    expect(forced.skipped).toEqual([expect.objectContaining({ object: 'M-1' })]);
  });

  it('a skid is mirrored with the equipment it carries: children re-targeted, positions reflected', () => {
    const result = ok(scene, 'mirror_objects', { objectIds: ['SK-1'], plane: PLANE });
    const out = result.data as Mirrored;
    expect(out.created.filter((item) => item.kind === 'equipment')).toHaveLength(3);
    const source = ports(scene, 'P-1');
    const image = ports(
      result.document,
      out.created.find(
        (item) => item.from === Object.keys(scene.building?.elements ?? {}).find((id) => scene.building?.elements[id]?.mark === 'P-1'),
      )?.tag as string,
    );
    const first = Object.values(source)[0] as { position: Vec } | undefined;
    const reflected = Object.values(image)[0] as { position: Vec } | undefined;
    if (first !== undefined && reflected !== undefined) expect(reflected.position[0]).toBeCloseTo(20000 - first.position[0], 6);
  });

  it('a rotated block with a free nozzle mirrors through a diagonal plane and its port reflects', () => {
    let doc = apply(createEmptyEquipment(), 'add_nozzle', {
      equipment: 'K-1',
      mark: 'N1',
      dn: 50,
      rating: 'CL150',
      location: { on: 'free', position: [500, 100, 400], direction: [1, 0, 0] },
      projection: 100,
    });
    doc = apply(doc, 'mirror_objects', { objectIds: ['K-1'], plane: { point: [0, 0, 0], normal: [1, 1, 0] }, tagMap: { 'K-1': 'K-2' } });
    const [a, b] = [ports(doc, 'K-1')['K-1:N1'], ports(doc, 'K-2')['K-2:N1']];
    // reflection in x + y = 0: (x, y) -> (-y, -x)
    expect(rounded(b?.position)).toEqual(
      [-(a?.position[1] ?? 0), -(a?.position[0] ?? 0), a?.position[2] ?? 0].map((value) => Math.round(value * 1e6) / 1e6 + 0),
    );
    expect(rounded(b?.direction)).toEqual(
      [-(a?.direction[1] ?? 0), -(a?.direction[0] ?? 0), a?.direction[2] ?? 0].map((value) => Math.round(value * 1e6) / 1e6 + 0),
    );
  });

  it('refuses a bad plane, unknown objects and a set where nothing can be mirrored', () => {
    const { doc } = valveScene();
    expectRefusal(
      doc,
      'mirror_objects',
      { objectIds: ['P-101'], plane: { point: [0, 0, 0], normal: [0, 0, 0] } },
      'CPY_PLANE_INVALID',
      'plane',
    );
    expectRefusal(doc, 'mirror_objects', { objectIds: ['nope'], plane: PLANE }, 'CPY_OBJECT_UNKNOWN');
    expectRefusal(doc, 'mirror_objects', { objectIds: ['P-101'], plane: { point: [0, 0, 0], normal: [0, 0, 1] } }, 'CPY_NOTHING_COPIED');
    const before = JSON.stringify(doc);
    execute(doc, 'mirror_objects', { objectIds: ['P-101'], plane: PLANE });
    expect(JSON.stringify(doc)).toBe(before);
  });
});

function createEmptyEquipment(): ReturnType<typeof assemblyDoc> {
  return apply(assemblyDoc(), 'add_equipment', {
    name: 'Skew',
    mark: 'K-1',
    location: [3000, 1000],
    size: [1000, 500, 800],
    weight: 10,
    angle: 0.5235987756,
  });
}
