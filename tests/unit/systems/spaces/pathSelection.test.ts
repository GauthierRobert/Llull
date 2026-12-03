/** define_space_from_selection, define_space_along_path and the exact membership of corridors and prisms (FR-S3P-22, S3P-SPC-01). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { getSpaces } from '@aec/systems/spaces/model';
import { spacesErrors } from '@aec/systems/spaces/validate';
import { coveredBy, penetrationDepth, rectangleOf } from '@aec/systems/spaces/pieces';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { equipmentScene, tagsOf, type SpaceRow } from './fixtures';

interface Contents {
  objects: Array<{ id: string; tag: string }>;
}

describe('define_space_from_selection', () => {
  it('encloses the bounds of the chosen objects (mark or id) with a margin and keeps affected exact', () => {
    const scene = equipmentScene();
    const result = execute(scene, 'define_space_from_selection', {
      name: 'M',
      kind: 'maintenance',
      objectIds: ['P-201', 'V-201'],
      margin: 500,
    });
    const space = (result.data as { space: SpaceRow }).space;
    expect(space.min).toEqual([1000, 750, -500]);
    expect(space.max).toEqual([6750 + 500, 2750 + 500, 7500]);
    expect(result.affected).toEqual([space.id]);
    expect(getSpaces(result.document).spaces[space.id]?.shape).toHaveProperty('box');
    expect(result.summary).toContain('around 2 object(s) with margin 500 mm');
  });

  it('is pure and rejects unknown objects, duplicate names, hazard mismatch, unknown parents and non-mm documents', () => {
    const scene = equipmentScene();
    const before = JSON.stringify(scene);
    const params = { name: 'M', kind: 'area', objectIds: ['P-201'] };
    execute(scene, 'define_space_from_selection', params);
    expect(JSON.stringify(scene)).toBe(before);
    expectRefusal(scene, 'define_space_from_selection', { ...params, objectIds: ['P-201', 'NOPE'] }, 'SPC_OBJECT_UNKNOWN');
    expectRefusal(scene, 'define_space_from_selection', { ...params, kind: 'hazardous' }, 'SPC_HAZARD_MISSING');
    expectRefusal(scene, 'define_space_from_selection', { ...params, parentId: 'x' }, 'SPC_PARENT_UNKNOWN');
    expectRefusal({ ...scene, units: 'm' }, 'define_space_from_selection', params, 'SPC_UNITS_UNSUPPORTED');
    const made = apply(scene, 'define_space_from_selection', params);
    expectRefusal(made, 'define_space_from_selection', params, 'SPC_NAME_DUPLICATE');
  });
});

describe('define_space_along_path', () => {
  const l = [
    [0, 0],
    [10000, 0],
    [10000, 10000],
  ];

  it('stores a corridor with square caps and reports its extent', () => {
    const result = execute(createEmptyDocument(), 'define_space_along_path', {
      name: 'ESC',
      kind: 'escape',
      polyline: l,
      width: 1000,
      zMin: 0,
      zMax: 2200,
    });
    const space = (result.data as { space: SpaceRow }).space;
    expect(space.min).toEqual([-500, -500, 0]);
    expect(space.max).toEqual([10500, 10500, 2200]);
    expect(result.affected).toEqual([space.id]);
    expect(spacesErrors(getSpaces(result.document))).toEqual([]);
  });

  it('tests membership exactly: an object in the inner corner is not in the L corridor although it is in its bounding box', () => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'In',
      mark: 'IN-1',
      location: [3500, 3500],
      size: [1000, 1000, 1000],
      weight: 1,
    });
    doc = apply(doc, 'add_equipment', { name: 'On', mark: 'ON-1', location: [5000, 0], size: [1000, 600, 1000], weight: 1 });
    doc = apply(doc, 'add_equipment', { name: 'Leg', mark: 'LEG-1', location: [10000, 7000], size: [600, 600, 1000], weight: 1 });
    doc = apply(doc, 'define_space_along_path', { name: 'ESC', kind: 'escape', polyline: l, width: 1000, zMin: -100, zMax: 2200 });
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'ESC', rule: 'overlap' }))).toEqual(['LEG-1', 'ON-1']);
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'ESC', rule: 'inside' }))).toEqual(['LEG-1', 'ON-1']);
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'ESC', rule: 'centroid' }))).toEqual(['LEG-1', 'ON-1']);
    const findings = data<{ findings: Array<{ code: string; message: string }> }>(doc, 'check_spaces', {}).findings;
    expect(findings.map((finding) => finding.code)).toEqual(['SPC_ESCAPE_OBSTRUCTED', 'SPC_ESCAPE_OBSTRUCTED']);
    expect(findings.some((finding) => finding.message.includes('IN-1'))).toBe(false);
  });

  it('an object that straddles the corridor edge overlaps but is not inside; a bend is gap-free', () => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'Edge',
      mark: 'ED-1',
      location: [5000, 600],
      size: [1000, 600, 1000],
      weight: 1,
    });
    doc = apply(doc, 'add_equipment', { name: 'Bend', mark: 'BD-1', location: [10000, 0], size: [800, 800, 1000], weight: 1 });
    doc = apply(doc, 'define_space_along_path', { name: 'ESC', kind: 'escape', polyline: l, width: 1000, zMin: -100, zMax: 2200 });
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'ESC', rule: 'overlap' }))).toEqual(['BD-1', 'ED-1']);
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'ESC', rule: 'inside' }))).toEqual(['BD-1']);
  });

  it('a prism is tested exactly too: an object in the notch of a concave prism is not a member', () => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'N',
      mark: 'N-1',
      location: [3500, 3500],
      size: [1000, 1000, 1000],
      weight: 1,
    });
    const polygon = [
      [0, 0],
      [10000, 0],
      [10000, 10000],
      [9000, 10000],
      [9000, 1000],
      [0, 1000],
    ];
    doc = apply(doc, 'define_space', { name: 'P', kind: 'area', prism: { polygon, zMin: -100, zMax: 3000 } });
    expect(tagsOf(data<Contents>(doc, 'space_contents', { spaceId: 'P', rule: 'overlap' }))).toEqual([]);
  });

  it('is pure and refuses bad input without changing the document', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    const params = { name: 'ESC', kind: 'escape', polyline: l, width: 1000, zMin: 0, zMax: 2200 };
    execute(doc, 'define_space_along_path', params);
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(
      doc,
      'define_space_along_path',
      {
        ...params,
        polyline: [
          [0, 0],
          [0, 0],
        ],
      },
      'SPC_EMPTY_VOLUME',
    );
    expectRefusal(doc, 'define_space_along_path', { ...params, zMax: -1 }, 'SPC_EMPTY_VOLUME');
    expectRefusal(doc, 'define_space_along_path', { ...params, kind: 'hazardous' }, 'SPC_HAZARD_MISSING');
    expectRefusal(doc, 'define_space_along_path', { ...params, parentId: 'zz' }, 'SPC_PARENT_UNKNOWN');
    expectRefusal(doc, 'define_space_along_path', { ...params, frame: 'nope' }, 'SPC_FRAME_UNKNOWN');
    expectRefusal({ ...doc, units: 'm' }, 'define_space_along_path', params, 'SPC_UNITS_UNSUPPORTED');
    const invalid = execute(doc, 'define_space_along_path', { ...params, width: 0 });
    expect(invalid.affected).toEqual([]);
    expect(invalid.summary).toContain('invalid params');
    const made = apply(doc, 'define_space_along_path', params);
    expectRefusal(made, 'define_space_along_path', params, 'SPC_NAME_DUPLICATE');
  });

  it('reads the polyline in a coordinate system once', () => {
    const doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'S90', origin: [1000, 0, 0], rotationDegCcw: 90 });
    const space = data<{ space: SpaceRow }>(doc, 'define_space_along_path', {
      name: 'ESC',
      kind: 'escape',
      polyline: [
        [0, 0],
        [2000, 0],
      ],
      width: 200,
      zMin: 0,
      zMax: 100,
      frame: 'S90',
    }).space;
    expect(space.min[0]).toBeCloseTo(900);
    expect(space.max[1]).toBeCloseTo(2100);
  });

  it('rejects malformed path shapes at load', () => {
    const base = { version: 1, spaceOrder: ['s'], ratings: {} };
    const slice = (path: unknown): unknown => ({ ...base, spaces: { s: { id: 's', name: 's', kind: 'area', shape: { path } } } });
    expect(
      spacesErrors(
        slice({
          polyline: [
            [0, 0],
            [1000, 0],
          ],
          width: 100,
          zMin: 0,
          zMax: 10,
        }),
      ),
    ).toEqual([]);
    expect(spacesErrors(slice({ polyline: [[0, 0]], width: 100, zMin: 0, zMax: 10 })).length).toBeGreaterThan(0);
    expect(
      spacesErrors(
        slice({
          polyline: [
            [0, 0],
            [1000, 0],
          ],
          width: 0,
          zMin: 0,
          zMax: 10,
        }),
      ).length,
    ).toBeGreaterThan(0);
    expect(
      spacesErrors(
        slice({
          polyline: [
            [0, 0],
            [1000, 0],
          ],
          width: 100,
          zMin: 10,
          zMax: 10,
        }),
      ).join(),
    ).toContain('zMax must be above zMin');
    expect(
      spacesErrors(
        slice({
          polyline: [
            [0, 0],
            [0, 0],
          ],
          width: 100,
          zMin: 0,
          zMax: 10,
        }),
      ).join(),
    ).toContain('consecutive');
    expect(
      spacesErrors(
        slice({
          polyline: [
            [0, 0],
            [1000, 0],
          ],
          width: 2e7,
          zMin: 0,
          zMax: 10,
        }),
      ).length,
    ).toBeGreaterThan(0);
  });
});

describe('convex piece geometry', () => {
  it('penetration depth and covering are exact', () => {
    const a = rectangleOf([0, 0], [10, 10]);
    expect(penetrationDepth(a, rectangleOf([8, 2], [20, 5]))).toBeCloseTo(2);
    expect(penetrationDepth(a, rectangleOf([10, 0], [20, 5]))).toBeCloseTo(0);
    expect(coveredBy(rectangleOf([1, 1], [9, 9]), [a])).toBe(true);
    expect(coveredBy(rectangleOf([1, 1], [11, 9]), [a])).toBe(false);
    expect(coveredBy(rectangleOf([1, 1], [19, 9]), [a, rectangleOf([10, 0], [20, 10])])).toBe(true);
    expect(coveredBy(rectangleOf([1, 1], [19, 9]), [a, rectangleOf([10.5, 0], [20, 10])])).toBe(false);
  });
});
