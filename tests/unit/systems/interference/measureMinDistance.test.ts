/** S3P-CPY-05: measure_min_distance, closed-form cases (box-box, cylinder-cylinder, skew pipe segments), contact and containment, plant tags, refusals, engine port. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { defaultContext } from '@core/commands/context';
import { meshBvhEngine, type GeometryQueryEngine } from '@core/geometry/geometryQueries';
import { bodyOf, shellsOf } from '@aec/systems/interference/distance/bodies';
import { minDistance } from '@aec/systems/interference/distance/minDistance';
import { apply, data as dataOf, expectRefusal } from '../../../helpers/commandAssertions';
import { expectPure } from '../../../helpers/expectNoOp';
import { addEquipment, addPipe, assignPump, libraryDocument } from '../../plant/data/dataFixtures';

interface Measured {
  distance: number;
  intersects: boolean;
  pointA: [number, number, number];
  pointB: [number, number, number];
  contained: string | null;
  engine: string;
}

const measure = (doc: CadDocument, a: string, b: string): Measured => dataOf<Measured>(doc, 'measure_min_distance', { a, b });
const idsOf = (doc: CadDocument): string[] => Object.keys(doc.entities);
const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });

function boxes(second: [number, number, number], sizeA = 10, sizeB = 10): { doc: CadDocument; a: string; b: string } {
  const first = apply(mm(), 'add_box', { size: [sizeA, sizeA, sizeA], position: [0, 0, 0] });
  const doc = apply(first, 'add_box', { size: [sizeB, sizeB, sizeB], position: second });
  const [a, b] = idsOf(doc) as [string, string];
  return { doc, a, b };
}

describe('measure_min_distance: minimum distance closed forms', () => {
  it('box-box face to face: the gap along the axis, with the facing witness points', () => {
    const { doc, a, b } = boxes([30, 0, 0]);
    const result = measure(doc, a, b);
    expect(result.distance).toBeCloseTo(20, 9);
    expect(result.intersects).toBe(false);
    expect(result.pointA[0]).toBeCloseTo(5, 9);
    expect(result.pointB[0]).toBeCloseTo(25, 9);
  });

  it('box-box corner to corner: sqrt(dx^2 + dy^2 + dz^2) between the facing corners', () => {
    const { doc, a, b } = boxes([25, 40, 55]);
    expect(measure(doc, a, b).distance).toBeCloseTo(Math.hypot(15, 30, 45), 9);
  });

  it('box-box edge to edge: sqrt(dx^2 + dy^2) with the shared z extent', () => {
    const { doc, a, b } = boxes([25, 40, 0]);
    expect(measure(doc, a, b).distance).toBeCloseTo(Math.hypot(15, 30), 9);
  });

  it('cylinder-cylinder, parallel axes: centre distance minus both radii (facets meet at the vertices on the axis between the centres)', () => {
    let doc = apply(mm(), 'add_cylinder', { radius: 50, height: 400, position: [0, 0, 0] });
    doc = apply(doc, 'add_cylinder', { radius: 30, height: 400, position: [200, 0, 0] });
    const [a, b] = idsOf(doc) as [string, string];
    expect(measure(doc, a, b).distance).toBeCloseTo(200 - 50 - 30, 9);
  });

  it('cylinder-cylinder, axes offset in height: the end rims are the nearest pair', () => {
    let doc = apply(mm(), 'add_cylinder', { radius: 50, height: 100, position: [0, 0, 0] });
    doc = apply(doc, 'add_cylinder', { radius: 50, height: 100, position: [0, 0, 300] });
    const [a, b] = idsOf(doc) as [string, string];
    expect(measure(doc, a, b).distance).toBeCloseTo(200, 9);
  });

  it('skew pipe segments (perpendicular, 300 mm apart in z): the centre-line distance minus the two pipe body half-widths', () => {
    const level = apply(mm(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    const first = addPipe(level, {
      points: [
        [0, 0, 1000],
        [4000, 0, 1000],
      ],
      dn: 50,
    });
    const second = addPipe(first.doc, {
      points: [
        [2000, -2000, 1300],
        [2000, 2000, 1300],
      ],
      dn: 50,
    });
    const outside = 60.3;
    expect(measure(second.doc, first.id, second.id).distance).toBeCloseTo(300 - outside, 6);
  });

  it('skew pipe segments, nearest pair at the end points: the end-to-line gap minus the half-width of the crossing pipe', () => {
    const level = apply(mm(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    const first = addPipe(level, {
      points: [
        [0, 0, 1000],
        [2000, 0, 1000],
      ],
      dn: 50,
    });
    const second = addPipe(first.doc, {
      points: [
        [3000, -2000, 1000],
        [3000, 2000, 1000],
      ],
      dn: 50,
    });
    expect(measure(second.doc, first.id, second.id).distance).toBeCloseTo(1000 - 60.3 / 2, 6);
  });
});

describe('measure_min_distance: contact and containment', () => {
  it('touching boxes: 0 with the contact point', () => {
    const { doc, a, b } = boxes([10, 0, 0]);
    const result = measure(doc, a, b);
    expect(result.distance).toBe(0);
    expect(result.intersects).toBe(true);
    expect(result.pointA[0]).toBeCloseTo(5, 9);
    expect(result.pointB).toEqual(result.pointA);
  });

  it('crossing boxes: 0', () => {
    const { doc, a, b } = boxes([6, 0, 0]);
    expect(measure(doc, a, b)).toMatchObject({ distance: 0, intersects: true, contained: null });
  });

  it('a mesh solid wholly inside another: 0, contained, the contact point inside both', () => {
    const { doc, a, b } = boxes([0, 0, 0], 100, 10);
    const result = measure(doc, a, b);
    expect(result).toMatchObject({ distance: 0, intersects: true, contained: 'b_in_a' });
    expect(measure(doc, b, a).contained).toBe('a_in_b');
    expect(Math.abs(result.pointA[0])).toBeLessThanOrEqual(5 + 1e-9);
  });

  it('clash bodies (equipment) wholly inside one another: 0 and contained; apart: the gap; plant tags resolve', () => {
    let doc = apply(libraryDocument(), 'add_level', { name: 'Mezzanine', elevation: 1000, height: 3000 });
    const levels = Object.keys(doc.building?.levels ?? {});
    const big = addEquipment(doc, { name: 'Big', location: [0, 0], size: [4000, 4000, 4000], levelId: levels[0] });
    const small = addEquipment(big.doc, { name: 'Small', location: [0, 0], size: [200, 200, 200], levelId: levels.at(-1) });
    const far = addEquipment(small.doc, { name: 'Far', location: [10000, 0], size: [1000, 1000, 1000] });
    doc = far.doc;
    const nested = measure(doc, big.id, small.id);
    expect(nested).toMatchObject({ distance: 0, intersects: true, contained: 'b_in_a' });
    const gap = measure(doc, big.id, far.id);
    expect(gap.distance).toBeCloseTo(10000 - 500 - 2000, 6);
    const assigned = assignPump(doc, far.id);
    const tagged = assignPump(assigned.doc, big.id);
    const tag = (id: string): string => tagged.doc.plant!.data!.objects[id]!.tag;
    expect(measure(tagged.doc, tag(assigned.objectId), tag(tagged.objectId)).distance).toBeCloseTo(gap.distance, 6);
    expect(measure(tagged.doc, assigned.objectId, big.id).distance).toBeCloseTo(gap.distance, 6);
  });

  it('a routed run (group of bodies) is measured as one object', () => {
    const level = apply(mm(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    const equipment = addEquipment(level, { name: 'Tank', location: [6000, 0], size: [1000, 1000, 1000] });
    const pipe = addPipe(equipment.doc, {
      points: [
        [0, 0, 400],
        [2000, 0, 400],
      ],
      dn: 50,
    });
    const result = measure(pipe.doc, pipe.id, equipment.id);
    expect(result.distance).toBeGreaterThan(0);
    expect(result.distance).toBeLessThan(6000);
  });
});

describe('measure_min_distance: refusals, purity, engine port', () => {
  it('refuses unknown objects, the same object twice and objects without a surface', () => {
    const { doc, a, b } = boxes([30, 0, 0]);
    expectRefusal(doc, 'measure_min_distance', { a, b: 'nope' }, 'MIN_OBJECT_UNKNOWN', 'b');
    expectRefusal(doc, 'measure_min_distance', { a: 'nope', b }, 'MIN_OBJECT_UNKNOWN', 'a');
    expectRefusal(doc, 'measure_min_distance', { a, b: a }, 'MIN_SAME_OBJECT', 'b');
    const withLine = apply(doc, 'draw_polyline', {
      points: [
        [0, 0],
        [10, 0],
      ],
    });
    const line = idsOf(withLine).at(-1) as string;
    expectRefusal(withLine, 'measure_min_distance', { a, b: line }, 'MIN_NO_GEOMETRY', 'b');
    const reserved = apply(libraryDocument(), 'assign_plant_object', {
      target: 'reserved',
      className: 'CentrifugalPump',
      hierarchy: 'U10',
      nextSequence: true,
    });
    const tag = Object.values(reserved.plant!.data!.objects)[0]!.tag;
    expectRefusal(
      apply(reserved, 'add_box', { size: [1, 1, 1], position: [0, 0, 0] }),
      'measure_min_distance',
      { a: tag, b: idsOf(reserved)[0] ?? 'x' },
      'MIN_NO_GEOMETRY',
    );
  });

  it('is pure', () => {
    const { doc, a, b } = boxes([30, 0, 0]);
    expectPure(doc, () => execute(doc, 'measure_min_distance', { a, b }));
  });

  it('answers through the installed geometry query engine (the native llull-bvh port) and names it', () => {
    const { doc, a, b } = boxes([30, 0, 0]);
    let calls = 0;
    const engine: GeometryQueryEngine = {
      ...meshBvhEngine,
      provenance: { engine: 'native-test', device: 'cpu', deterministic: true },
      placedDistanceBatch: (meshes, queries) => {
        calls += 1;
        return meshBvhEngine.placedDistanceBatch(meshes, queries);
      },
    };
    const result = execute(doc, 'measure_min_distance', { a, b }, { ...defaultContext(), geometryQueries: engine });
    expect(calls).toBe(1);
    expect((result.data as Measured).engine).toBe('native-test');
    expect((result.data as Measured).distance).toBeCloseTo(20, 9);
  });
});

describe('measure_min_distance: bodies', () => {
  it('names an element without a clash body (a slab), a body above the triangle limit and an unknown object', () => {
    const slab = apply(mm(), 'add_slab', {
      boundary: [
        [0, 0],
        [4000, 0],
        [4000, 3000],
        [0, 3000],
      ],
    });
    const slabId = Object.keys(slab.building?.elements ?? {})[0] as string;
    const { doc, a } = boxes([30, 0, 0]);
    const both = apply(slab, 'add_box', { size: [10, 10, 10], position: [0, 0, 0] });
    expectRefusal(both, 'measure_min_distance', { a: slabId, b: idsOf(both)[0] as string }, 'MIN_NO_GEOMETRY', 'a');
    expect(bodyOf(doc, a, 5)).toMatchObject({ ok: false, code: 'MIN_TOO_LARGE' });
    const level = apply(mm(), 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
    const pipe = addPipe(level, {
      points: [
        [0, 0, 400],
        [2000, 0, 400],
        [2000, 2000, 400],
      ],
      dn: 50,
    });
    expect(bodyOf(pipe.doc, pipe.id, 12)).toMatchObject({ ok: false, code: 'MIN_TOO_LARGE' });
    expect(bodyOf(pipe.doc, pipe.id)).toMatchObject({ ok: true });
    expect(bodyOf(doc, 'nobody')).toMatchObject({ ok: false, code: 'MIN_OBJECT_UNKNOWN' });
  });

  it('skips the containment test of a pair too large for it and says so (containmentChecked false)', () => {
    const { doc, a, b } = boxes([0, 0, 0], 100, 10);
    const first = bodyOf(doc, a);
    const second = bodyOf(doc, b);
    expect(first.ok && second.ok).toBe(true);
    if (!first.ok || !second.ok) return;
    const huge = { ...first.body, samples: Array.from({ length: 4_000_001 }, () => [0, 0, 0] as [number, number, number]) };
    const result = minDistance(meshBvhEngine, huge, { ...second.body, samples: huge.samples });
    expect(result?.containmentChecked).toBe(false);
    expect(result?.distance).toBeGreaterThanOrEqual(0);
  });
});

describe('measure_min_distance: open meshes and lumps', () => {
  it('a sheet 195 mm above a box is 195 away, not inside: an open mesh has no inside (containmentChecked false)', () => {
    let doc = apply(mm(), 'create_nurbs_surface', {
      degreeU: 1,
      degreeV: 1,
      poles: [
        [
          [-500, -500, 0],
          [-500, 500, 0],
        ],
        [
          [500, -500, 0],
          [500, 500, 0],
        ],
      ],
    });
    doc = apply(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, -200] });
    const [sheet, box] = idsOf(doc) as [string, string];
    const result = dataOf<Measured & { containmentChecked: boolean }>(doc, 'measure_min_distance', { a: sheet, b: box });
    expect(result.distance).toBeCloseTo(195, 9);
    expect(result.intersects).toBe(false);
    expect(result.contained).toBeNull();
    expect(result.containmentChecked).toBe(false);
  });

  it('a sheet inside a closed box is still found (the box is closed, the sheet is the inner body)', () => {
    let doc = apply(mm(), 'add_box', { size: [2000, 2000, 2000], position: [0, 0, 0] });
    doc = apply(doc, 'create_nurbs_surface', {
      degreeU: 1,
      degreeV: 1,
      poles: [
        [
          [-100, -100, 0],
          [-100, 100, 0],
        ],
        [
          [100, -100, 0],
          [100, 100, 0],
        ],
      ],
    });
    const [box, sheet] = idsOf(doc) as [string, string];
    expect(measure(doc, sheet, box)).toMatchObject({ distance: 0, contained: 'a_in_b' });
  });

  it('an instance of two lumps is inside when ANY lump is: one sample per connected shell', () => {
    let doc = apply(mm(), 'add_box', { size: [10, 10, 10], position: [5000, 0, 0] });
    doc = apply(doc, 'add_box', { size: [10, 10, 10], position: [0, 0, 0] });
    const [far, near] = idsOf(doc) as [string, string];
    const component = execute(doc, 'create_component', { name: 'pair', entityIds: [far, near] });
    doc = component.document;
    const instance = component.affected[0] as string;
    doc = apply(doc, 'add_box', { size: [1000, 1000, 1000], position: [0, 0, 0] });
    const outer = idsOf(doc).at(-1) as string;
    expect(measure(doc, instance, outer)).toMatchObject({ distance: 0, intersects: true, contained: 'a_in_b' });
  });

  it('shellsOf: two cubes are two closed shells, an open triangle is not closed, an empty soup is not closed', () => {
    const cube = (x: number): number[][] => {
      const v = (dx: number, dy: number, dz: number): number[] => [x + dx, dy, dz];
      const q = (a: number[], b: number[], c: number[], d: number[]): number[][] => [a, b, c, a, c, d];
      return [
        ...q(v(0, 0, 0), v(0, 1, 0), v(1, 1, 0), v(1, 0, 0)),
        ...q(v(0, 0, 1), v(1, 0, 1), v(1, 1, 1), v(0, 1, 1)),
        ...q(v(0, 0, 0), v(1, 0, 0), v(1, 0, 1), v(0, 0, 1)),
        ...q(v(0, 1, 0), v(0, 1, 1), v(1, 1, 1), v(1, 1, 0)),
        ...q(v(0, 0, 0), v(0, 0, 1), v(0, 1, 1), v(0, 1, 0)),
        ...q(v(1, 0, 0), v(1, 1, 0), v(1, 1, 1), v(1, 0, 1)),
      ];
    };
    const two = shellsOf([...cube(0), ...cube(10)].flat());
    expect(two.closed).toBe(true);
    expect(two.samples).toHaveLength(2);
    expect(shellsOf([0, 0, 0, 1, 0, 0, 0, 1, 0]).closed).toBe(false);
    expect(shellsOf([]).closed).toBe(false);
  });
});
