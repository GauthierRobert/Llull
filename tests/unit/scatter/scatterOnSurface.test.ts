/** RV-M8 scatter_on_surface: determinism, density, area weighting, slope, minDistance, scale buckets, rotations, limits and every refusal code. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { decodedTransforms } from '@core/geometry/instanceArrays';
import { INSTANCE_STRIDE, MAX_ARRAY_INSTANCES, type InstanceArray } from '@core/model/instanceArray';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { matFromEulerXYZ } from '@lib/axisRotation';
import { hashText } from '@lib/hash';
import { apply, expectRefusal, ok } from '../../helpers/commandAssertions';
import { expectPure } from '../../helpers/expectNoOp';

interface Site {
  doc: CadDocument;
  ground: string;
  hill: string;
}

/** A 100 x 100 x 2 slab (top at z = 1), a sphere, and component `tree`. */
function site(): Site {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [100, 100, 2], position: [0, 0, 0] });
  doc = apply(doc, 'add_sphere', { radius: 20, position: [300, 0, 0] });
  doc = apply(doc, 'add_cylinder', { radius: 1, height: 6, position: [1000, 0, 0] });
  const [ground, hill, seed] = doc.order as [string, string, string];
  doc = apply(doc, 'create_component', { name: 'Tree', entityIds: [seed], componentId: 'tree' });
  return { doc, ground, hill };
}

const arraysOf = (doc: CadDocument): InstanceArray[] => Object.values(doc.instanceArrays ?? {});
const table = (array: InstanceArray): Float64Array => decodedTransforms(array) as Float64Array;
const points = (doc: CadDocument): number[][] =>
  arraysOf(doc).flatMap((array) => {
    const t = table(array);
    return Array.from({ length: array.count }, (_, i) => Array.from(t.subarray(i * INSTANCE_STRIDE, (i + 1) * INSTANCE_STRIDE)));
  });
const fingerprint = (doc: CadDocument): string =>
  hashText(
    arraysOf(doc)
      .map((array) => `${array.id}:${array.scale?.join(',') ?? ''}:${array.transforms}`)
      .join('|'),
  );
const FLAT = { maxSlopeDeg: 10 };

describe('scatter_on_surface', () => {
  it('places count points on the surface as one packed array, no entity, one feature step', () => {
    const s = site();
    const result = ok(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', count: 200, seed: 1, ...FLAT });
    expect(result.affected).toEqual([]);
    expect(Object.keys(result.document.entities)).toEqual(Object.keys(s.doc.entities));
    const [array] = arraysOf(result.document);
    expect(arraysOf(result.document)).toHaveLength(1);
    expect(array).toMatchObject({ componentId: 'tree', count: 200, layerId: 'layer-default' });
    expect(array?.scale).toBeUndefined();
    for (const p of points(result.document)) {
      expect(Math.abs(p[0] as number)).toBeLessThanOrEqual(50 + 1e-9);
      expect(Math.abs(p[1] as number)).toBeLessThanOrEqual(50 + 1e-9);
      expect(p[2]).toBeCloseTo(1, 9);
    }
    expect(result.data).toMatchObject({ requested: 200, placed: 200, counts: [200], arrayIds: [array?.id] });
    expect(result.document.featureHistory.at(-1)?.name).toBe('scatter_on_surface');
    expect(result.summary).toContain('placed 200 of 200');
  });

  it('is deterministic: the same inputs give bit-identical transforms, another seed gives others', () => {
    const s = site();
    const params = {
      surfaceIds: [s.ground, s.hill],
      componentId: 'tree',
      count: 500,
      seed: 99,
      minDistance: 3,
      scaleRange: [0.5, 2],
      rotation: 'align_normal',
    };
    const a = fingerprint(apply(s.doc, 'scatter_on_surface', params));
    expect(fingerprint(apply(s.doc, 'scatter_on_surface', params))).toBe(a);
    expect(fingerprint(apply(s.doc, 'scatter_on_surface', { ...params, seed: 100 }))).not.toBe(a);
    const loaded = deserializeDocument(serializeDocument(apply(s.doc, 'scatter_on_surface', params)));
    expect(fingerprint(loaded)).toBe(a);
  });

  it('derives the count from density x eligible area', () => {
    const s = site();
    const result = ok(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', density: 0.01, seed: 3, ...FLAT });
    expect((result.data as { areaSquareUnits: number }).areaSquareUnits).toBeCloseTo(10000, 6);
    expect(points(result.document)).toHaveLength(100);
  });

  it('weights surfaces by area', () => {
    let s = site();
    s = { ...s, doc: apply(s.doc, 'add_box', { size: [50, 100, 2], position: [500, 0, 0] }) };
    const small = s.doc.order.at(-1) as string;
    const result = ok(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground, small], componentId: 'tree', count: 4000, seed: 5, ...FLAT });
    const onSmall = points(result.document).filter((p) => (p[0] as number) > 400).length;
    expect(onSmall / 4000).toBeGreaterThan(0.31);
    expect(onSmall / 4000).toBeLessThan(0.36);
  });

  it('keeps to triangles within maxSlopeDeg of +Z', () => {
    const s = site();
    const all = points(apply(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', count: 400, seed: 2 }));
    expect(all.some((p) => Math.abs((p[2] as number) - 1) > 0.5)).toBe(true);
    const sphere = points(
      apply(s.doc, 'scatter_on_surface', { surfaceIds: [s.hill], componentId: 'tree', count: 400, seed: 2, maxSlopeDeg: 45 }),
    );
    expect(sphere.length).toBe(400);
    for (const p of sphere) expect(p[2]).toBeGreaterThan(20 * Math.cos((60 * Math.PI) / 180));
  });

  it('never puts two points closer than minDistance, and warns when it cannot fill the count', () => {
    const s = site();
    const base = { surfaceIds: [s.ground], componentId: 'tree', seed: 8, ...FLAT };
    const full = points(apply(s.doc, 'scatter_on_surface', { ...base, count: 150, minDistance: 6 }));
    expect(full).toHaveLength(150);
    const closest = (list: number[][]): number => {
      let best = Infinity;
      for (let i = 0; i < list.length; i += 1)
        for (let j = i + 1; j < list.length; j += 1)
          best = Math.min(best, Math.hypot(...[0, 1, 2].map((k) => (list[i]?.[k] as number) - (list[j]?.[k] as number))));
      return best;
    };
    expect(closest(full)).toBeGreaterThanOrEqual(6);
    const crowded = ok(s.doc, 'scatter_on_surface', { ...base, count: 3000, minDistance: 20 });
    const placed = points(crowded.document);
    const data = crowded.data as { placed: number; requested: number; warnings: { code: string }[] };
    expect(data.requested).toBe(3000);
    expect(data.placed).toBe(placed.length);
    expect(placed.length).toBeGreaterThan(5);
    expect(placed.length).toBeLessThan(3000);
    expect(data.warnings.map((w) => w.code)).toEqual(['SCATTER_UNDERFILLED']);
    expect(closest(placed)).toBeGreaterThanOrEqual(20);
  });

  it('bounds the rejection work of a pathological request: returns fast, under-filled with the warning', () => {
    const s = site();
    const started = Date.now();
    const result = ok(s.doc, 'scatter_on_surface', {
      surfaceIds: [s.ground],
      componentId: 'tree',
      count: MAX_ARRAY_INSTANCES,
      seed: 3,
      minDistance: 40,
      ...FLAT,
    });
    expect(Date.now() - started).toBeLessThan(8000);
    const data = result.data as { placed: number; requested: number; warnings: { code: string }[] };
    expect(data.requested).toBe(MAX_ARRAY_INSTANCES);
    expect(data.placed).toBeLessThan(50);
    expect(data.warnings.map((w) => w.code)).toEqual(['SCATTER_UNDERFILLED']);
  });

  it('accepts maxSlopeDeg only within 0..90 (the described range)', () => {
    const s = site();
    const base = { surfaceIds: [s.ground], componentId: 'tree', count: 5, seed: 1 };
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, maxSlopeDeg: 120 }, 'CMD_INVALID_PARAMS', 'maxSlopeDeg');
    expect(ok(s.doc, 'scatter_on_surface', { ...base, maxSlopeDeg: 90 }).data).toBeDefined();
  });

  it('splits members into scale buckets, one array each, scaled to the slice middle', () => {
    const s = site();
    const result = ok(s.doc, 'scatter_on_surface', {
      surfaceIds: [s.ground],
      componentId: 'tree',
      count: 400,
      seed: 4,
      scaleRange: [0.5, 2],
      ...FLAT,
    });
    const arrays = arraysOf(result.document);
    expect(arrays).toHaveLength(4);
    expect(arrays.map((array) => array.scale?.[0])).toEqual([0.6875, 1.0625, 1.4375, 1.8125]);
    expect(arrays.every((array) => array.scale?.[0] === array.scale?.[1] && array.scale?.[1] === array.scale?.[2])).toBe(true);
    expect(arrays.reduce((sum, array) => sum + array.count, 0)).toBe(400);
    expect(arrays.map((array) => array.name)).toEqual(['tree_scatter_1', 'tree_scatter_2', 'tree_scatter_3', 'tree_scatter_4']);
    expect((result.data as { scales: number[] }).scales).toEqual([0.6875, 1.0625, 1.4375, 1.8125]);
    const two = arraysOf(
      apply(s.doc, 'scatter_on_surface', {
        surfaceIds: [s.ground],
        componentId: 'tree',
        count: 400,
        seed: 4,
        scaleRange: [1, 3],
        scaleBuckets: 2,
        ...FLAT,
      }),
    );
    expect(two.map((array) => array.scale?.[0])).toEqual([1.5, 2.5]);
    const fixed = arraysOf(
      apply(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', count: 50, seed: 4, scaleRange: [2, 2], ...FLAT }),
    );
    expect(fixed).toHaveLength(1);
    expect(fixed[0]?.scale).toEqual([2, 2, 2]);
  });

  it('skips buckets nobody falls into', () => {
    const s = site();
    const arrays = arraysOf(
      apply(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', count: 1, seed: 4, scaleRange: [1, 2], ...FLAT }),
    );
    expect(arrays).toHaveLength(1);
    expect(arrays[0]?.count).toBe(1);
  });

  it('rotates: random_z turns about Z only, none keeps zero, align_normal puts +Z on the surface normal', () => {
    const s = site();
    const base = { surfaceIds: [s.hill], componentId: 'tree', count: 200, seed: 6 };
    const randomZ = points(apply(s.doc, 'scatter_on_surface', base));
    expect(randomZ.every((p) => p[3] === 0 && p[4] === 0)).toBe(true);
    const turns = new Set(randomZ.map((p) => p[5]));
    expect(turns.size).toBeGreaterThan(150);
    expect(randomZ.every((p) => (p[5] as number) >= 0 && (p[5] as number) < 2 * Math.PI)).toBe(true);
    expect(points(apply(s.doc, 'scatter_on_surface', { ...base, rotation: 'none' })).every((p) => p.slice(3).every((c) => c === 0))).toBe(
      true,
    );
    for (const p of points(apply(s.doc, 'scatter_on_surface', { ...base, rotation: 'align_normal' }))) {
      const m = matFromEulerXYZ([p[3] as number, p[4] as number, p[5] as number]);
      const up = [m[2], m[5], m[8]];
      const out = [(p[0] as number) - 300, p[1] as number, p[2] as number].map((c) => c / 20);
      expect(up[0]! * out[0]! + up[1]! * out[1]! + up[2]! * out[2]!).toBeGreaterThan(0.9);
    }
  });

  it('is pure and its result survives a save and load', () => {
    const s = site();
    const params = { surfaceIds: [s.ground], componentId: 'tree', count: 30, seed: 1, scaleRange: [1, 2] };
    expectPure(s.doc, () => execute(s.doc, 'scatter_on_surface', params));
    const done = apply(s.doc, 'scatter_on_surface', params);
    expect(deserializeDocument(serializeDocument(done)).instanceArrays).toEqual(done.instanceArrays);
  });

  it('refuses with a stable code and leaves the document unchanged', () => {
    const s = site();
    const base = { surfaceIds: [s.ground], componentId: 'tree', count: 10, seed: 1 };
    const light = apply(s.doc, 'add_light', { lightType: 'sun' });
    const lightId = Object.values(light.entities).find((e) => e.kind === 'light')?.id as string;
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, surfaceIds: ['ghost'] }, 'SCATTER_NO_SURFACE', 'surfaceIds');
    expectRefusal(light, 'scatter_on_surface', { ...base, surfaceIds: [lightId] }, 'SCATTER_NO_SURFACE');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, surfaceIds: [s.hill], maxSlopeDeg: 0.001 }, 'SCATTER_NO_SURFACE', 'maxSlopeDeg');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, componentId: 'nope' }, 'SCATTER_COMPONENT_UNKNOWN');
    const empty = {
      ...s.doc,
      components: { ...s.doc.components, hollow: { ...s.doc.components['tree']!, id: 'hollow', entities: {}, order: [] } },
    };
    expectRefusal(empty, 'scatter_on_surface', { ...base, componentId: 'hollow' }, 'SCATTER_COMPONENT_UNKNOWN');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, count: MAX_ARRAY_INSTANCES + 1 }, 'SCATTER_LIMIT');
    expectRefusal(s.doc, 'scatter_on_surface', { surfaceIds: [s.ground], componentId: 'tree', density: 1e9, seed: 1 }, 'SCATTER_LIMIT');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, count: undefined }, 'SCATTER_PARAMS_INVALID');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, density: 1 }, 'SCATTER_PARAMS_INVALID');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, scaleRange: [3, 1] }, 'SCATTER_PARAMS_INVALID');
    expectRefusal(s.doc, 'scatter_on_surface', { ...base, layerId: 'nope' }, 'SCATTER_PARAMS_INVALID');
    expectRefusal(
      s.doc,
      'scatter_on_surface',
      { surfaceIds: [s.ground], componentId: 'tree', density: 1e-12, seed: 1 },
      'SCATTER_PARAMS_INVALID',
    );
  });
});
