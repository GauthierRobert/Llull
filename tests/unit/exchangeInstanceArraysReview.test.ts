/** Review round of VIS1 step 5: export_code omitted-member count + STEP fallback, gpu glTF budget / shared accessors / values, codegen lines. */
import { afterEach, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setGeometryKernel } from '@core/geometry/kernel';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { exportStepFile, type CadExchangePort } from '@protocol/exchangeTools';
import { apply } from '../helpers/commandAssertions';
import { fakeKernel } from '../helpers/fakeKernel';

afterEach(() => setGeometryKernel(null));

const component = (boxes: ReadonlyArray<{ size: [number, number, number]; position: [number, number, number] }>): CadDocument => {
  let doc = createEmptyDocument();
  for (const box of boxes) doc = apply(doc, 'add_box', box);
  return apply(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' });
};
const one = (): CadDocument => component([{ size: [10, 20, 30], position: [0, 0, 0] }]);
const pair = (): CadDocument =>
  component([
    { size: [10, 20, 30], position: [0, 0, 0] },
    { size: [4, 4, 4], position: [50, 0, 0] },
  ]);
const arrayOf = (doc: CadDocument, params: Record<string, unknown>): CadDocument =>
  apply(doc, 'add_instance_array', { componentId: 'bolt', ...params });
const arrayId = (doc: CadDocument): string => Object.keys(doc.instanceArrays ?? {})[0] as string;

interface Gltf {
  nodes: Array<{ mesh?: number; extensions?: Record<string, { attributes: Record<string, number> }>; extras?: Record<string, unknown> }>;
  meshes: Array<{ primitives: Array<{ attributes: Record<string, number> }> }>;
  accessors: Array<{ count: number; type: string; bufferView: number; byteOffset?: number; min?: number[]; max?: number[] }>;
  bufferViews: Array<{ byteOffset?: number }>;
  buffers: Array<{ uri: string }>;
}
const gltfOf = (doc: CadDocument, params: Record<string, unknown>): Gltf =>
  JSON.parse((execute(doc, 'export_gltf', params).data as { text: string }).text) as Gltf;
const floats = (json: Gltf, accessor: number): number[] => {
  const entry = json.accessors[accessor] as Gltf['accessors'][number];
  const bin = Buffer.from((json.buffers[0] as { uri: string }).uri.split(',')[1] as string, 'base64');
  const start = bin.byteOffset + (json.bufferViews[entry.bufferView]?.byteOffset ?? 0) + (entry.byteOffset ?? 0);
  const width = entry.type === 'VEC4' ? 4 : 3;
  return Array.from(new Float32Array(bin.buffer.slice(start, start + entry.count * width * 4)));
};
const instancedNodes = (json: Gltf): Gltf['nodes'] => json.nodes.filter((node) => node.extensions !== undefined);
const attributesOf = (node: Gltf['nodes'][number]): Record<string, number> =>
  node.extensions?.['EXT_mesh_gpu_instancing']?.attributes as Record<string, number>;

describe('export_code reports the array members it leaves out', () => {
  const codeData = (doc: CadDocument): { omittedArrayMembers: number; text: string } =>
    execute(doc, 'export_code', { language: 'cadquery' }).data as { omittedArrayMembers: number; text: string };

  it('0 within the limit, the member count over it, the count of an undecodable table', () => {
    const small = arrayOf(one(), { counts: [3, 1, 1], step: [100, 0, 0] });
    expect(codeData(small).omittedArrayMembers).toBe(0);
    const big = arrayOf(one(), { counts: [50, 50, 1], step: [30, 30, 30] });
    expect(codeData(big).omittedArrayMembers).toBe(2500);
    const id = arrayId(small);
    const broken: CadDocument = { ...small, instanceArrays: { [id]: { ...(small.instanceArrays ?? {})[id]!, transforms: 'AAAA' } } };
    expect(codeData(broken).omittedArrayMembers).toBe(0);
    expect(
      (execute(broken, 'export_code', { language: 'cadquery' }).data as { undecodableArrayMembers: number }).undecodableArrayMembers,
    ).toBe(3);
    expect(codeData(one()).omittedArrayMembers).toBe(0);
  });

  it('the over-limit note names the alternatives', () => {
    const big = arrayOf(one(), { counts: [50, 50, 1], step: [30, 30, 30] });
    const { summary } = execute(big, 'export_code', { language: 'openscad' });
    expect(summary).toContain('detach or split the array');
    expect(summary).toContain('export_step_ap242 (up to 10,000 members)');
  });
});

describe('per-language placements of a rotated, non-uniformly scaled member', () => {
  const doc = arrayOf(one(), {
    counts: [2, 1, 1],
    step: [100, 0, 0],
    origin: [5, 6, 7],
    rotation: [0, 0, Math.PI / 2],
    scale: [1, 2, 1.5],
  });
  const textOf = (language: string): string => (execute(doc, 'export_code', { language }).data as { text: string }).text;

  it.each(['cadquery', 'build123d', 'freecad'])(
    '%s: a box of the scaled size at each member position, rotated 90 degrees about Z',
    (language) => {
      const text = textOf(language);
      expect(text).toContain('box((10, 40, 45), position=(5, 6, 7), rotation=(0, 0, 90)');
      expect(text).toContain('box((10, 40, 45), position=(105, 6, 7), rotation=(0, 0, 90)');
    },
  );

  it('openscad: translate / rotate / cube per member', () => {
    const text = textOf('openscad');
    expect(text).toContain('translate([5, 6, 7]) rotate([0, 0, 90]) cube([10, 40, 45], center = true)');
    expect(text).toContain('translate([105, 6, 7]) rotate([0, 0, 90]) cube([10, 40, 45], center = true)');
  });
});

describe('export_step with an array export_code cannot hold', () => {
  const bridge = (calls: string[]): CadExchangePort => ({
    runProgram: () => {
      calls.push('runProgram');
      return Promise.reject(new Error('the code path must not be taken'));
    },
    importStep: () => Promise.reject(new Error('unused')),
  });

  it('2500 members: the exact kernel writes the STEP (the Python bridge is not asked) and the summary says why', async () => {
    setGeometryKernel(fakeKernel({ step: 'ISO-10303-21;\nEND-ISO-10303-21;\n' }));
    const doc = arrayOf(one(), { counts: [50, 50, 1], step: [30, 30, 30] });
    const calls: string[] = [];
    const file = await exportStepFile(() => doc, bridge(calls), { name: 'part' });
    expect(calls).toEqual([]);
    expect('error' in file, 'error' in file ? file.error : '').toBe(false);
    if ('error' in file) return;
    expect(file.summary).toContain('leaves out 2500 instance-array member(s)');
    expect(file.summary).toContain('exact OCC kernel wrote this STEP with every member');
    expect(Buffer.from(file.stepBase64, 'base64').toString()).toContain('ISO-10303-21');
  });

  it('over 10,000 members: an EXPORT_ARRAY_BUDGET error, nothing written', async () => {
    setGeometryKernel(fakeKernel({ step: 'ISO-10303-21;\nEND-ISO-10303-21;\n' }));
    const doc = arrayOf(one(), { counts: [101, 100, 1], step: [10, 10, 10] });
    const written: string[] = [];
    const port: CadExchangePort = {
      ...bridge([]),
      writeExchangeFile: (fileName) => {
        written.push(fileName);
        return Promise.resolve(fileName);
      },
    };
    const file = await exportStepFile(() => doc, port, {});
    expect('error' in file && file.error).toContain('EXPORT_ARRAY_BUDGET');
    expect('error' in file && file.error).not.toContain('LLULL_PYTHON is off');
    expect('error' in file && file.error).toContain('code leaves out 10100');
    expect(written).toEqual([]);
  });

  it('a document whose only solids are over-limit array members is not "no 3D solids"', async () => {
    setGeometryKernel(fakeKernel({ step: 'ISO-10303-21;\nEND-ISO-10303-21;\n' }));
    const withArray = arrayOf(one(), { counts: [50, 50, 1], step: [30, 30, 30] });
    const { [withArray.order[0] as string]: _source, ...entities } = withArray.entities;
    const doc: CadDocument = { ...withArray, entities, order: [] };
    const file = await exportStepFile(() => doc, bridge([]), {});
    expect('error' in file, 'error' in file ? file.error : '').toBe(false);
  });

  it('a small array still goes through the code path', async () => {
    const doc = arrayOf(one(), { counts: [3, 1, 1], step: [100, 0, 0] });
    const calls: string[] = [];
    await expect(exportStepFile(() => doc, bridge(calls), {})).rejects.toThrow('code path');
    expect(calls).toEqual(['runProgram']);
  });
});

describe('export_gltf gpu: budget counts instances written, accessors are shared, values are right', () => {
  it('a 2-child component with more than half the instance limit of members is refused before anything is built', () => {
    const doc = arrayOf(pair(), { counts: [100, 100, 51], step: [10, 10, 10] });
    const started = Date.now();
    const result = execute(doc, 'export_gltf', { instancing: 'gpu' });
    expect(result.rejected, result.summary).toBe(true);
    expect(result.summary).toContain('EXPORT_ARRAY_BUDGET');
    expect(Date.now() - started).toBeLessThan(5000);
    const fine = arrayOf(one(), { counts: [100, 100, 51], step: [10, 10, 10] });
    expect(execute(fine, 'export_gltf', { instancing: 'gpu' }).rejected).toBeUndefined();
  });

  it('the nodes of one array share its TRANSLATION / ROTATION / SCALE accessors and its member ids', () => {
    const doc = arrayOf(pair(), { counts: [3, 2, 1], step: [100, 200, 300], rotation: [0.3, 0.5, 0.7], scale: [1, 2, 1.5] });
    const json = gltfOf(doc, { instancing: 'gpu', entityIds: [arrayId(doc)] });
    const nodes = instancedNodes(json);
    expect(nodes).toHaveLength(2);
    expect(attributesOf(nodes[0] as Gltf['nodes'][number])).toEqual(attributesOf(nodes[1] as Gltf['nodes'][number]));
    expect(nodes[0]?.extras).toEqual(nodes[1]?.extras);
    expect(json.accessors.filter((a) => a.count === 6 && a.type === 'VEC3')).toHaveLength(2);
  });

  it('translations are metres, Y-up; the rotation is the Y-up quaternion; scale swaps y and z', () => {
    const doc = arrayOf(one(), {
      counts: [3, 2, 1],
      step: [100, 200, 300],
      origin: [5, 6, 7],
      rotation: [0, 0, Math.PI / 2],
      scale: [1, 2, 1.5],
    });
    const json = gltfOf(doc, { instancing: 'gpu', entityIds: [arrayId(doc)] });
    const attributes = attributesOf(instancedNodes(json)[0] as Gltf['nodes'][number]);
    const translation = floats(json, attributes['TRANSLATION'] as number);
    // member 0 (5, 6, 7) mm and member 1 (105, 6, 7) mm -> (x, z, -y) * 0.001
    [0.005, 0.007, -0.006, 0.105, 0.007, -0.006].forEach((value, i) => expect(translation[i]).toBeCloseTo(value, 6));
    const rotation = floats(json, attributes['ROTATION'] as number);
    // a quarter turn about llull Z is a quarter turn about glTF Y
    for (let member = 0; member < 6; member++)
      [0, Math.SQRT1_2, 0, Math.SQRT1_2].forEach((value, i) => expect(rotation[member * 4 + i]).toBeCloseTo(value, 6));
    expect(floats(json, attributes['SCALE'] as number).slice(0, 3)).toEqual([1, 1.5, 2]);
  });

  it('a component child with an offset lands where the expanded member puts it', () => {
    const doc = component([{ size: [10, 20, 30], position: [50, 0, 0] }]);
    const arr = arrayOf(doc, { counts: [2, 1, 1], step: [100, 0, 0], origin: [5, 6, 7] });
    const gpu = gltfOf(arr, { instancing: 'gpu', entityIds: [arrayId(arr)] });
    const node = instancedNodes(gpu)[0] as Gltf['nodes'][number];
    const prototype = gpu.accessors[gpu.meshes[node.mesh as number]?.primitives[0]?.attributes['POSITION'] as number];
    const offset = floats(gpu, attributesOf(node)['TRANSLATION'] as number).slice(0, 3);
    const expanded = gltfOf(arr, { entityIds: [`${arrayId(arr)}#0`] });
    const placed = expanded.accessors[expanded.meshes[expanded.nodes[0]?.mesh as number]?.primitives[0]?.attributes['POSITION'] as number];
    (prototype?.min ?? []).forEach((value, i) => expect(value + (offset[i] ?? 0)).toBeCloseTo(placed?.min?.[i] ?? NaN, 5));
    expect(prototype?.min?.[0]).toBeGreaterThan(0.04);
  });
});
