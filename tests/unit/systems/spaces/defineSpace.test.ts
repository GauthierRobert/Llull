/** define_space, delete_space and the spaces slice validator (FR-S3P-22, TR-S3P-08). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getSpaces } from '@aec/systems/spaces/model';
import { spacesErrors } from '@aec/systems/spaces/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { box, withSpace, type SpaceRow } from './fixtures';

const AREA = { name: 'AREA-1', kind: 'area', box: box([0, 0, 0], [10000, 6000, 6000]) };

describe('define_space', () => {
  it('stores a box space, returns its id and extent and appends it to the order', () => {
    const doc = createEmptyDocument();
    const result = execute(doc, 'define_space', AREA);
    const space = (result.data as { space: SpaceRow }).space;
    expect(space).toMatchObject({ name: 'AREA-1', kind: 'area', centre: [5000, 3000, 3000], min: [0, 0, 0], max: [10000, 6000, 6000] });
    expect(result.affected).toEqual([space.id]);
    expect(getSpaces(result.document).spaceOrder).toEqual([space.id]);
    expect(getSpaces(result.document).spaces[space.id]?.shape).toEqual({ box: box([0, 0, 0], [10000, 6000, 6000]) });
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'define_space', AREA);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('stores a prism and reports its extent; the parent may be given by name', () => {
    const { doc } = withSpace(createEmptyDocument(), AREA);
    const result = execute(doc, 'define_space', {
      name: 'ZONE-1',
      kind: 'zone',
      prism: {
        polygon: [
          [0, 0],
          [4000, 0],
          [4000, 3000],
        ],
        zMin: 0,
        zMax: 3000,
      },
      parentId: 'AREA-1',
    });
    const space = (result.data as { space: SpaceRow }).space;
    expect(space.min).toEqual([0, 0, 0]);
    expect(space.max).toEqual([4000, 3000, 3000]);
    const stored = getSpaces(result.document).spaces[space.id];
    expect(stored?.parentId).toBe(getSpaces(doc).spaceOrder[0]);
  });

  it('converts a box given in a frame once to world: a plain translation stays a box, 90 degrees swaps the axes, 30 degrees makes a prism', () => {
    let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'S0', origin: [1000, 2000, 100], rotationDegCcw: 0 });
    doc = apply(doc, 'define_coordinate_system', { name: 'S90', origin: [0, 0, 0], rotationDegCcw: 90 });
    doc = apply(doc, 'define_coordinate_system', { name: 'S30', origin: [100000, 50000, 0], rotationDegCcw: 30 });
    const local = box([0, 0, 0], [2000, 1000, 500]);
    const translated = data<{ space: SpaceRow }>(doc, 'define_space', { name: 'a', kind: 'area', box: local, frame: 'S0' }).space;
    expect([translated.min, translated.max]).toEqual([
      [1000, 2000, 100],
      [3000, 3000, 600],
    ]);
    const turned = data<{ space: SpaceRow }>(doc, 'define_space', { name: 'b', kind: 'area', box: local, frame: 'S90' }).space;
    expect(turned.min.map((v) => Math.round(v))).toEqual([-1000, 0, 0]);
    expect(turned.max.map((v) => Math.round(v))).toEqual([0, 2000, 500]);
    const result = execute(doc, 'define_space', { name: 'c', kind: 'area', box: local, frame: 'S30' });
    const stored = getSpaces(result.document).spaces[(result.data as { space: SpaceRow }).space.id]?.shape;
    expect(stored).toHaveProperty('prism');
    const polygon = (stored as unknown as { prism: { polygon: number[][] } }).prism.polygon;
    expect(polygon[1]?.[0]).toBeCloseTo(100000 + 2000 * Math.cos(Math.PI / 6), 6);
    expect(polygon[1]?.[1]).toBeCloseTo(50000 + 2000 * Math.sin(Math.PI / 6), 6);
  });

  it('refuses empty volumes, bad shapes, parents, duplicates, hazards, frames and units with their codes', () => {
    const { doc } = withSpace(createEmptyDocument(), AREA);
    expectRefusal(doc, 'define_space', { name: 'x', kind: 'area', box: box([0, 0, 0], [0, 10, 10]) }, 'SPC_EMPTY_VOLUME', 'box');
    expectRefusal(doc, 'define_space', { name: 'x', kind: 'area', box: box([5, 0, 0], [1, 10, 10]) }, 'SPC_EMPTY_VOLUME');
    const flat = {
      polygon: [
        [0, 0],
        [1000, 0],
        [2000, 0],
      ],
      zMin: 0,
      zMax: 10,
    };
    expectRefusal(doc, 'define_space', { name: 'x', kind: 'area', prism: flat }, 'SPC_EMPTY_VOLUME', 'prism');
    const bow = {
      polygon: [
        [0, 0],
        [1000, 1000],
        [1000, 0],
        [0, 1000],
      ],
      zMin: 0,
      zMax: 10,
    };
    expectRefusal(doc, 'define_space', { name: 'x', kind: 'area', prism: bow }, 'SPC_EMPTY_VOLUME');
    expectRefusal(
      doc,
      'define_space',
      {
        name: 'x',
        kind: 'area',
        prism: {
          ...flat,
          polygon: [
            [0, 0],
            [1, 0],
            [0, 1],
          ],
          zMax: 0,
        },
      },
      'SPC_EMPTY_VOLUME',
    );
    expectRefusal(doc, 'define_space', { name: 'x', kind: 'area' }, 'SPC_SHAPE_INVALID');
    expectRefusal(doc, 'define_space', { ...AREA, prism: bow }, 'SPC_SHAPE_INVALID');
    expectRefusal(doc, 'define_space', { ...AREA, name: 'new', parentId: 'nope' }, 'SPC_PARENT_UNKNOWN', 'parentId');
    expectRefusal(doc, 'define_space', AREA, 'SPC_NAME_DUPLICATE', 'name');
    expectRefusal(doc, 'define_space', { ...AREA, name: 'H', kind: 'hazardous' }, 'SPC_HAZARD_MISSING', 'hazard');
    expectRefusal(doc, 'define_space', { ...AREA, name: 'H', hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' } }, 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space', { ...AREA, name: 'F', frame: 'nope' }, 'SPC_FRAME_UNKNOWN', 'frame');
    expectRefusal({ ...doc, units: 'm' }, 'define_space', { ...AREA, name: 'U' }, 'SPC_UNITS_UNSUPPORTED');
  });

  it('accepts a hazardous space with its classification', () => {
    const doc = apply(createEmptyDocument(), 'define_space', {
      ...AREA,
      name: 'H',
      kind: 'hazardous',
      hazard: { zone: 1, gasGroup: 'IIB', tClass: 'T3' },
    });
    expect(Object.values(getSpaces(doc).spaces)[0]?.hazard).toEqual({ zone: 1, gasGroup: 'IIB', tClass: 'T3' });
  });
});

describe('delete_space', () => {
  it('removes the space and re-parents its children to its parent', () => {
    let doc = createEmptyDocument();
    const root = withSpace(doc, AREA);
    const mid = withSpace(root.doc, { ...AREA, name: 'MID', kind: 'zone', parentId: root.id });
    const leaf = withSpace(mid.doc, { ...AREA, name: 'LEAF', kind: 'zone', parentId: mid.id });
    doc = leaf.doc;
    const result = execute(doc, 'delete_space', { spaceId: 'MID' });
    expect(result.affected).toEqual([mid.id, leaf.id]);
    const slice = getSpaces(result.document);
    expect(slice.spaceOrder).toEqual([root.id, leaf.id]);
    expect(slice.spaces[leaf.id]?.parentId).toBe(root.id);
    const rootDeleted = getSpaces(execute(result.document, 'delete_space', { spaceId: root.id }).document);
    expect(rootDeleted.spaces[leaf.id]?.parentId).toBeUndefined();
  });

  it('is pure and refuses an unknown space', () => {
    const { doc } = withSpace(createEmptyDocument(), AREA);
    const before = JSON.stringify(doc);
    execute(doc, 'delete_space', { spaceId: 'AREA-1' });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'delete_space', { spaceId: 'nope' }, 'SPC_SPACE_UNKNOWN', 'spaceId');
  });
});

describe('spaces slice validation', () => {
  const space = { id: 's1', name: 'A', kind: 'area', shape: { box: box([0, 0, 0], [1, 1, 1]) } };
  const slice = { version: 1, spaces: { s1: space }, spaceOrder: ['s1'], ratings: {} };

  it('accepts a valid slice and an absent one', () => {
    expect(spacesErrors(slice)).toEqual([]);
    expect(spacesErrors(undefined)).toEqual([]);
  });

  it('rejects unknown kinds, malformed records, dangling parents and inconsistent attachments (a dangling host is kept)', () => {
    expect(spacesErrors({ ...slice, spaces: { s1: { ...space, kind: 'bogus' } } }).length).toBeGreaterThan(0);
    expect(
      spacesErrors({ ...slice, spaces: { s1: { ...space, shape: { box: { min: [0, 0], max: [1, 1, 1] } } } } }).length,
    ).toBeGreaterThan(0);
    expect(spacesErrors({ ...slice, spaces: { s1: { ...space, parentId: 'gone' } } })[0]).toContain('parentId');
    expect(spacesErrors({ ...slice, spaces: { s1: { ...space, parentId: 's1' } } }).join()).toContain('own ancestor');
    expect(spacesErrors({ ...slice, spaces: { s1: { ...space, kind: 'hazardous' } } })[0]).toContain('hazard');
    expect(spacesErrors({ ...slice, spaces: { s1: { id: 's1', name: 'A', kind: 'area' } } })[0]).toContain('exactly one');
    const attached = { id: 's1', name: 'A', kind: 'maintenance', attachedTo: { objectId: 'gone', offset: [0, 0, 0], size: [1, 1, 1] } };
    expect(spacesErrors({ ...slice, spaces: { s1: attached } })).toEqual([]);
    expect(spacesErrors({ ...slice, spaceOrder: [] })[0]).toContain('missing');
    expect(spacesErrors('x').length).toBeGreaterThan(0);
  });
});
