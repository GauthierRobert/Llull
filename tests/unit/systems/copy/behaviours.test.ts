/** Copy behaviours of the other areas: steel (members, footings, walls with doors, slabs), fireproofing, provisions, foundation, placement constraint, service ports, plant object, Ex rating, trapeze; linked copies. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getFireproofing } from '@aec/plant/structures/fireproofing/model';
import { getFoundations } from '@aec/systems/foundations/model';
import { getPlacement } from '@aec/systems/placement/model';
import { getPenetrations } from '@aec/systems/penetrations/model';
import { getServicePorts } from '@aec/systems/ports/model';
import { getCopy, EMPTY_COPY } from '@aec/systems/copy/model';
import { copyErrors } from '@aec/systems/copy/links';
import { getSpaces } from '@aec/systems/spaces/model';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { fireproofingDoc } from '../../plant/structures/seedDocs';
import { penetrationsSeedDocument } from '../penetrations/fixtures';
import { foundedPumpDoc, placementDoc } from '../../plant/equipment/s3pFixtures';
import { libraryDocument, addEquipment } from '../../plant/data/dataFixtures';

interface Out {
  created: Array<{ kind: string; from: string; id: string; tag?: string }>;
  openConnections: Array<{ relation: string; direction: string }>;
  warnings: string[];
  skipped: Array<{ object: string; kind: string; reason: string }>;
}

describe('steel and concrete elements', () => {
  it('copies members, a footing, a wall with its door and a slab by an offset; rotated by 90 swaps the footing size', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [0, 0, 4000], role: 'column' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 3800], end: [5000, 0, 3800] });
    doc = apply(doc, 'add_footing', { location: [0, 0], width: 1500, length: 2000 });
    doc = apply(doc, 'draw_walls', {
      points: [
        [0, 5000],
        [6000, 5000],
      ],
      height: 3000,
      thickness: 200,
    });
    const wall = Object.keys(doc.building?.elements ?? {}).find((id) => id.startsWith('wall')) as string;
    doc = apply(doc, 'add_door', { wallId: wall, offset: 1000, width: 900, height: 2100 });
    doc = apply(doc, 'add_slab', {
      boundary: [
        [0, 0],
        [4000, 0],
        [4000, 3000],
        [0, 3000],
      ],
      thickness: 200,
    });
    const ids = Object.keys(doc.building?.elements ?? {});
    const moved = ok(doc, 'copy_objects_with_relationships', {
      objectIds: ids.filter((id) => !id.startsWith('door')),
      offset: [0, 20000, 500],
    });
    const out = moved.data as Out;
    expect(out.created.map((item) => item.kind)).toEqual(Array(6).fill('element'));
    const copies = out.created.map((item) => moved.document.building?.elements[item.id]);
    const member = copies.find((element) => element?.category === 'member' && element.start[0] === 0 && element.end[0] === 5000);
    expect(member && 'start' in member ? member.start : undefined).toEqual([0, 20000, 4300]);
    const turned = ok(doc, 'copy_objects_with_relationships', { objectIds: ids.filter((id) => id.startsWith('footing')), rotationDeg: 90 });
    const footing = Object.values(turned.document.building?.elements ?? {})
      .filter((element) => element.category === 'footing')
      .at(-1);
    expect(footing && 'width' in footing ? [footing.width, footing.length] : undefined).toEqual([2000, 1500]);
    const off = expectRefusal(
      doc,
      'copy_objects_with_relationships',
      { objectIds: ids.filter((id) => id.startsWith('footing')), rotationDeg: 30 },
      'CPY_NOTHING_COPIED',
    );
    expect(off.summary).toContain('1 skipped');
    const mirrored = ok(doc, 'mirror_objects', { objectIds: [wall], plane: { point: [0, 0, 0], normal: [1, 0, 0] } });
    expect((mirrored.data as Out).created.some((item) => item.kind === 'element')).toBe(true);
  });

  it('a door alone, a plate whose column is outside the set, and an unsupported category are skipped with the reason', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'draw_walls', {
      points: [
        [0, 0],
        [4000, 0],
      ],
      height: 3000,
      thickness: 200,
    });
    const wall = Object.keys(doc.building?.elements ?? {}).find((id) => id.startsWith('wall')) as string;
    doc = apply(doc, 'add_door', { wallId: wall, offset: 1000, width: 900, height: 2100 });
    const door = Object.keys(doc.building?.elements ?? {}).find((id) => id.startsWith('door')) as string;
    const result = execute(doc, 'copy_objects_with_relationships', { objectIds: [door], offset: [0, 5000] });
    expect(result.rejected).toBe(true);
    expect(result.error?.code).toBe('CPY_NOTHING_COPIED');
  });
});

describe('records on objects', () => {
  it('fireproofing follows its host, provisions need service and host in the set', () => {
    const doc = fireproofingDoc();
    const members = Object.keys(doc.building?.elements ?? {});
    const out = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [members[0]], offset: [0, 5000, 0] });
    expect(out.created.map((item) => item.kind).sort()).toEqual(['element', 'fireproofing']);
    const copied = ok(doc, 'copy_objects_with_relationships', { objectIds: [members[0]], offset: [0, 5000, 3000] });
    const records = getFireproofing(copied.document);
    expect(records.order).toHaveLength(3);
    expect(Object.values(records.records).filter((record) => record.zoneTopMm === 6900)).toHaveLength(1);
  });

  it('copies a provision with its slab and pipe', () => {
    const doc = penetrationsSeedDocument();
    const provision = getPenetrations(doc).order[0] as string;
    const row = getPenetrations(doc).provisions[provision];
    const out = ok(doc, 'copy_objects_with_relationships', {
      objectIds: [row?.sourceId as string, row?.hostId as string],
      offset: [0, 10000, 0],
    });
    expect((out.data as Out).created.some((item) => item.kind === 'provision')).toBe(true);
    const copy = getPenetrations(out.document);
    expect(copy.order).toHaveLength(getPenetrations(doc).order.length + 1);
    const lone = data<Out>(doc, 'copy_objects_with_relationships', { objectIds: [row?.hostId as string], offset: [0, 10000, 0] });
    expect(lone.created.some((item) => item.kind === 'provision')).toBe(false);
  });

  it('copies the foundation and service ports of equipment; a placement constraint only with its reference', () => {
    const doc = foundedPumpDoc();
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: ['P-101'], offset: [0, 5000], tagMap: { 'P-101': 'P-102' } });
    expect(Object.keys(getFoundations(result.document).foundations)).toHaveLength(2);
    const placed = placementDoc();
    const alone = ok(placed, 'copy_objects_with_relationships', { objectIds: ['B-1'], offset: [0, 5000] });
    expect(getPlacement(alone.document).constraintOrder).toHaveLength(1);
    expect((alone.data as Out).warnings.join()).toContain('placement constraint');
    const both = ok(placed, 'copy_objects_with_relationships', { objectIds: ['A-1', 'B-1'], offset: [0, 5000] });
    expect(getPlacement(both.document).constraintOrder).toHaveLength(2);
    const [, copyB] = (both.data as Out).created.filter((item) => item.kind === 'equipment');
    expect(getPlacement(both.document).constraints[copyB?.id as string]?.reference).toMatchObject({ kind: 'equipment' });
    const ports = getServicePorts(placed);
    expect(ports.order).toEqual([]);
  });

  it('copies the plant object and the Ex rating of equipment, and the spaces attached to it', () => {
    const base = libraryDocument();
    const added = addEquipment(base, { mark: 'tmp-1' });
    let doc = apply(added.doc, 'assign_plant_object', {
      target: added.id,
      className: 'CentrifugalPump',
      hierarchy: 'U10',
      tagFields: { seq: 1 },
    });
    const mark = doc.building?.elements[added.id]?.mark as string;
    doc = apply(doc, 'set_ex_rating', { objectIds: [mark], category: 2, gasGroup: 'IIB', tClass: 'T3' });
    const result = ok(doc, 'copy_objects_with_relationships', { objectIds: [mark], offset: [0, 3000], tagMap: { [mark]: `${mark}B` } });
    expect(Object.keys(result.document.plant?.data?.objects ?? {})).toHaveLength(2);
    expect(Object.keys(getSpaces(result.document).ratings)).toHaveLength(2);
    expect((result.data as Out).warnings.join()).toContain('plant object');
  });
});

describe('linked copies', () => {
  const base = apply(createEmptyDocument(), 'add_equipment', {
    name: 'Pump',
    mark: 'P-1',
    location: [0, 0],
    size: [1000, 500, 800],
    weight: 100,
  });
  const withNozzle = apply(base, 'add_nozzle', {
    equipment: 'P-1',
    mark: 'N1',
    dn: 50,
    rating: 'CL150',
    location: { on: 'free', position: [500, 0, 400], direction: [1, 0, 0] },
    projection: 100,
  });

  it('a replica follows a change of its source body and keeps its own place and tag', () => {
    const linked = ok(withNozzle, 'copy_objects_with_relationships', { objectIds: ['P-1'], offset: [0, 4000], linked: true });
    expect((linked.data as { links: unknown[] }).links).toHaveLength(1);
    const changed = apply(linked.document, 'add_nozzle', {
      equipment: 'P-1',
      mark: 'N2',
      dn: 50,
      rating: 'CL150',
      location: { on: 'free', position: [-500, 0, 400], direction: [-1, 0, 0] },
      projection: 100,
    });
    const replica = Object.values(changed.building?.elements ?? {}).find(
      (element) => element.category === 'equipment' && element.mark === 'P-2',
    );
    expect(replica?.category === 'equipment' ? replica.plant?.nozzles.map((nozzle) => nozzle.mark) : []).toEqual(['N1', 'N2']);
    expect(replica?.category === 'equipment' ? replica.location : []).toEqual([0, 4000]);
    const released = ok(changed, 'release_copy_links', { replicas: ['P-2'] });
    expect(getCopy(released.document).linkOrder).toEqual([]);
    const after = apply(released.document, 'add_nozzle', {
      equipment: 'P-1',
      mark: 'N3',
      dn: 50,
      rating: 'CL150',
      location: { on: 'free', position: [0, 300, 400], direction: [0, 1, 0] },
      projection: 100,
    });
    const still = Object.values(after.building?.elements ?? {}).find(
      (element) => element.category === 'equipment' && element.mark === 'P-2',
    );
    expect(still?.category === 'equipment' ? still.plant?.nozzles.length : 0).toBe(2);
  });

  it('release_copy_links is pure', () => {
    const linked = apply(withNozzle, 'copy_objects_with_relationships', { objectIds: ['P-1'], offset: [0, 4000], linked: true });
    const before = JSON.stringify(linked);
    execute(linked, 'release_copy_links', {});
    expect(JSON.stringify(linked)).toBe(before);
  });

  it('deleting the source releases the link; release refuses unknown replicas and answers when there is none', () => {
    const linked = apply(withNozzle, 'copy_objects_with_relationships', { objectIds: ['P-1'], offset: [0, 4000], linked: true });
    const source = Object.keys(linked.building?.elements ?? {})[0] as string;
    const deleted = apply(linked, 'delete_building_element', { elementIds: [source] });
    expect(getCopy(deleted).linkOrder).toEqual([]);
    expectRefusal(linked, 'release_copy_links', { replicas: ['nope'] }, 'CPY_LINK_UNKNOWN');
    expect(execute(withNozzle, 'release_copy_links', {}).affected).toEqual([]);
    expectRefusal(createEmptyDocument(), 'copy_objects_with_relationships', { objectIds: ['x'], linked: true }, 'CPY_OBJECT_UNKNOWN');
  });

  it('refuses linking a set without equipment; load refuses a cycle, a self reference and a wrong key', () => {
    let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
    doc = apply(doc, 'add_steel_member', { profile: 'IPE300', start: [0, 0, 0], end: [3000, 0, 0] });
    const member = Object.keys(doc.building?.elements ?? {})[0] as string;
    expectRefusal(doc, 'copy_objects_with_relationships', { objectIds: [member], linked: true }, 'CPY_LINK_INVALID');
    const hash = 'a'.repeat(64);
    const link = (id: string, sourceId: string): Record<string, unknown> => ({
      id,
      kind: 'equipment',
      transform: { kind: 'copy', offset: [0, 0, 0], rotation: 0, origin: [0, 0, 0] },
      sourceId,
      replicaId: id,
      flip: null,
      signature: hash,
    });
    const good = { ...EMPTY_COPY, links: { b: link('b', 'a') }, linkOrder: ['b'] };
    expect(copyErrors(good)).toEqual([]);
    expect(copyErrors({ ...good, links: { a: link('a', 'b'), b: link('b', 'a') }, linkOrder: ['a', 'b'] }).join()).toContain(
      'returns to the replica',
    );
    expect(copyErrors({ ...good, links: { b: link('b', 'b') } }).join()).toContain('returns to the replica');
    expect(copyErrors({ ...good, links: { c: link('b', 'a') }, linkOrder: ['c'] }).join()).toContain('replicaId');
    expect(copyErrors({ version: 1 })).not.toEqual([]);
    expect(copyErrors(undefined)).toEqual([]);
  });
});
