/** space_contents (membership rules), attach_space (following the host) and the interference aspects of attached spaces (FR-S3P-22, 23). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { getSpaces } from '@aec/systems/spaces/model';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { trayDoc } from '../electrical/fixtures';
import { box, equipmentScene, tagsOf, withSpace, type SpaceRow } from './fixtures';

type Contents = { objects: Array<{ id: string; tag: string; kind: string }>; space: SpaceRow };

const AREA = { name: 'AREA-200', kind: 'area', box: box([0, 0, 0], [10000, 6000, 6000]) };

describe('space_contents', () => {
  const scene = withSpace(equipmentScene(), AREA);
  const contents = (rule: string, extra: Record<string, unknown> = {}): Contents =>
    data<Contents>(scene.doc, 'space_contents', { spaceId: scene.id, rule, ...extra });

  it('applies centroid, overlap and inside (VC-S3P-20)', () => {
    expect(tagsOf(contents('centroid'))).toEqual(['P-201', 'V-201']);
    expect(tagsOf(contents('overlap'))).toEqual(['P-201', 'TK-201', 'V-201']);
    expect(tagsOf(contents('inside'))).toEqual(['P-201']);
  });

  it('defaults to centroid, accepts the space by name and filters by kind', () => {
    const byName = data<Contents>(scene.doc, 'space_contents', { spaceId: 'AREA-200' });
    expect(tagsOf(byName)).toEqual(['P-201', 'V-201']);
    expect(byName.space).toMatchObject({ id: scene.id, name: 'AREA-200', kind: 'area', centre: [5000, 3000, 3000] });
    expect(contents('overlap', { kinds: ['equipment'] }).objects).toHaveLength(3);
    expect(contents('overlap', { kinds: ['pipe'] }).objects).toEqual([]);
  });

  it('is pure and reports ids and kinds', () => {
    const before = JSON.stringify(scene.doc);
    const result = contents('centroid');
    expect(JSON.stringify(scene.doc)).toBe(before);
    expect(result.objects[0]).toMatchObject({ tag: 'P-201', kind: 'equipment' });
    expect(result.objects[0]?.id).toMatch(/^equipment-/);
  });

  it('tests prisms by point-in-polygon in plan: a triangle keeps the pump, drops the drum its AABB would catch', () => {
    const triangle = withSpace(equipmentScene(), {
      name: 'TRI',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [8000, 0],
          [0, 5000],
        ],
        zMin: 0,
        zMax: 5000,
      },
    });
    const at = (rule: string): Contents => data<Contents>(triangle.doc, 'space_contents', { spaceId: triangle.id, rule });
    expect(tagsOf(at('centroid'))).toEqual(['P-201']);
    expect(tagsOf(at('overlap'))).toEqual(['P-201', 'V-201']);
    expect(tagsOf(at('inside'))).toEqual(['P-201']);
  });

  it('counts routed runs (clash-source bodies) as objects of kind run', () => {
    const doc = trayDoc();
    const placed = withSpace(doc, { name: 'RACK', kind: 'area', box: box([-5000, -5000, 3000], [30000, 30000, 6000]) });
    const found = data<Contents>(placed.doc, 'space_contents', { spaceId: placed.id, rule: 'overlap', kinds: ['run'] });
    expect(found.objects.length).toBeGreaterThan(0);
    expect(found.objects.every((object) => object.kind === 'run' && object.tag === object.id)).toBe(true);
  });

  it('refuses an unknown space, a non-mm document and a space whose host is gone', () => {
    expectRefusal(scene.doc, 'space_contents', { spaceId: 'nope' }, 'SPC_SPACE_UNKNOWN');
    expectRefusal({ ...scene.doc, units: 'cm' }, 'space_contents', { spaceId: scene.id }, 'SPC_UNITS_UNSUPPORTED');
    const attached = execute(scene.doc, 'attach_space', {
      objectId: 'P-201',
      offset: [0, 0, 0],
      kind: 'maintenance',
      size: [500, 500, 500],
    });
    const id = (attached.data as { space: SpaceRow }).space.id;
    const hostId = getSpaces(attached.document).spaces[id]?.attachedTo?.objectId as string;
    const gone = apply(attached.document, 'delete_building_element', { elementIds: [hostId] });
    expectRefusal(gone, 'space_contents', { spaceId: id }, 'SPC_HOST_MISSING');
  });
});

describe('attach_space', () => {
  const base = equipmentScene();

  it('puts the box base centre at the host placement point + offset and reports the true centre (SC-S3P-06)', () => {
    const result = execute(base, 'attach_space', {
      objectId: 'P-201',
      kind: 'maintenance',
      offset: [1500, 0, 0],
      size: [1000, 1000, 1200],
    });
    const space = (result.data as { space: SpaceRow }).space;
    expect(space.centre).toEqual([3500, 2000, 600]);
    expect(space.min).toEqual([3000, 1500, 0]);
    expect(space.max).toEqual([4000, 2500, 1200]);
    expect(space.name).toBe('P-201-maintenance');
    expect(getSpaces(result.document).spaces[space.id]?.shape).toBeUndefined();
  });

  it('follows the host: move_building_element moves the space, nothing else is stored', () => {
    const attached = execute(base, 'attach_space', {
      objectId: 'P-201',
      kind: 'maintenance',
      offset: [1500, 0, 0],
      size: [1000, 1000, 1200],
    });
    const id = (attached.data as { space: SpaceRow }).space.id;
    const hostId = getSpaces(attached.document).spaces[id]?.attachedTo?.objectId as string;
    const moved = apply(attached.document, 'move_building_element', { elementIds: [hostId], delta: [2000, 0] });
    expect(getSpaces(moved)).toBe(getSpaces(attached.document));
    const after = data<Contents>(moved, 'space_contents', { spaceId: id, rule: 'overlap' });
    expect(after.space.centre).toEqual([5500, 2000, 600]);
    expect(tagsOf(after)).toEqual(['V-201']);
  });

  it('rotates the offset and the size with the host: a quarter turn stays a box, 30 degrees makes a prism', () => {
    const turned = apply(base, 'update_equipment', { currentMark: 'P-201', angle: Math.PI / 2 });
    const quarter = execute(turned, 'attach_space', {
      objectId: 'P-201',
      kind: 'operation',
      offset: [1500, 0, 0],
      size: [1000, 400, 1000],
    });
    const space = (quarter.data as { space: SpaceRow }).space;
    expect(space.min.map((v) => Math.round(v))).toEqual([1800, 3000, 0]);
    expect(space.max.map((v) => Math.round(v))).toEqual([2200, 4000, 1000]);
    const skewed = apply(base, 'update_equipment', { currentMark: 'P-201', angle: Math.PI / 6 });
    const result = execute(skewed, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'operation', size: [1000, 400, 1000] });
    const extent = (result.data as { space: SpaceRow }).space;
    const [hx, hy] = [Math.cos(Math.PI / 6) * 500 + Math.sin(Math.PI / 6) * 200, Math.sin(Math.PI / 6) * 500 + Math.cos(Math.PI / 6) * 200];
    expect(extent.min[0]).toBeCloseTo(2000 - hx, 6);
    expect(extent.max[1]).toBeCloseTo(2000 + hy, 6);
    // the pump corner (2500, 2300) lies outside the turned rectangle but inside its AABB: centroid rule uses the plan polygon
    const probe = apply(result.document, 'add_equipment', {
      name: 'Probe',
      mark: 'PR-1',
      location: [2000 + hx - 30, 2000 + hy - 30],
      size: [40, 40, 100],
      weight: 1,
    });
    const found = data<Contents>(probe, 'space_contents', { spaceId: extent.id, rule: 'centroid' });
    expect(tagsOf(found)).toEqual(['P-201']);
  });

  it('turns an existing space into an attachment, keeping its extent as the size', () => {
    const placed = withSpace(base, { name: 'MNT', kind: 'maintenance', box: box([0, 0, 0], [1000, 800, 600]) });
    const result = execute(placed.doc, 'attach_space', { spaceId: 'MNT', objectId: 'V-201', offset: [0, 0, 100] });
    const space = (result.data as { space: SpaceRow; size: number[] }).space;
    expect(space.id).toBe(placed.id);
    expect(space.min).toEqual([5500, 1600, 100]);
    expect(space.max).toEqual([6500, 2400, 700]);
    expect(getSpaces(result.document).spaceOrder).toEqual([placed.id]);
  });

  it('refuses invalid input with codes and is pure', () => {
    const before = JSON.stringify(base);
    const size = [1, 1, 1];
    execute(base, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'maintenance', size });
    expect(JSON.stringify(base)).toBe(before);
    expectRefusal(base, 'attach_space', { objectId: 'P-201', size }, 'SPC_ATTACH_INVALID', 'kind');
    expectRefusal(base, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out' }, 'SPC_ATTACH_INVALID', 'size');
    expectRefusal(base, 'attach_space', { objectId: 'nope', offset: [0, 0, 0], kind: 'keep_out', size }, 'SPC_OBJECT_UNKNOWN', 'objectId');
    expectRefusal(base, 'attach_space', { objectId: 'P-201', spaceId: 'nope' }, 'SPC_SPACE_UNKNOWN');
    expectRefusal(
      base,
      'attach_space',
      { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size: [1, 0, 1] },
      'SPC_EMPTY_VOLUME',
      'size',
    );
    expectRefusal(base, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'hazardous', size }, 'SPC_HAZARD_MISSING');
    expectRefusal(
      base,
      'attach_space',
      { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size, hazard: { zone: 0, gasGroup: 'IIA', tClass: 'T1' } },
      'SPC_HAZARD_MISSING',
    );
    expectRefusal(
      { ...base, units: 'ft' },
      'attach_space',
      { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size },
      'SPC_UNITS_UNSUPPORTED',
    );
    const named = apply(base, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size, name: 'K' });
    expectRefusal(
      named,
      'attach_space',
      { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size, name: 'K' },
      'SPC_NAME_DUPLICATE',
      'name',
    );
    const second = apply(named, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size });
    const third = apply(second, 'attach_space', { objectId: 'P-201', offset: [0, 0, 0], kind: 'keep_out', size });
    expect(Object.values(getSpaces(third).spaces).map((space) => space.name)).toEqual(['K', 'P-201-keep_out', 'P-201-keep_out-2']);
  });
});
