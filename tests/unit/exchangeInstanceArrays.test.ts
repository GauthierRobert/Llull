/** VIS1 next step 5: export_gltf / export_obj / export_stl / export_3mf cover instance arrays (members as placed copies of the prototype). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { ARRAY_UNAWARE_COMMANDS } from '@core/commands/instanceArray/omittedNotice';
import { instanceMemberId } from '@core/model/instanceArray';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../helpers/commandAssertions';
import { expectPure } from '../helpers/expectNoOp';
import { type FakeXdeKernel, fakeXdeKernel } from '../helpers/fakeXdeKernel';

/** Component `bolt` = one box (12 triangles); the source box stays in the document (12 more). */
function withBolt(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_box', { size: [10, 20, 30], position: [0, 0, 0] });
  return apply(doc, 'create_component', { name: 'Bolt', entityIds: doc.order, componentId: 'bolt' });
}

const GRID = { componentId: 'bolt', counts: [3, 2, 2], step: [100, 200, 300], origin: [5, 6, 7] };
const arrayDoc = (params: Record<string, unknown> = GRID): CadDocument => apply(withBolt(), 'add_instance_array', params);
const arrayIdOf = (doc: CadDocument): string => Object.keys(doc.instanceArrays ?? {})[0] as string;
const baseTriangles = (doc: CadDocument): number =>
  (execute(doc, 'export_stl', { entityIds: doc.order }).data as { triangleCount: number }).triangleCount;

interface Gltf {
  nodes: Array<{ name?: string; extensions?: Record<string, { attributes: Record<string, number> }>; extras?: Record<string, unknown> }>;
  accessors: Array<{ count: number }>;
  extensionsUsed?: string[];
}
const gltfOf = (doc: CadDocument, params: Record<string, unknown> = {}): { json: Gltf; data: Record<string, number>; summary: string } => {
  const result = execute(doc, 'export_gltf', params);
  expect(result.rejected, result.summary).toBeUndefined();
  return {
    json: JSON.parse((result.data as { text: string }).text) as Gltf,
    data: result.data as Record<string, number>,
    summary: result.summary,
  };
};

describe('arrays are no longer reported as omitted by the exporters that read them', () => {
  it('lists only the commands that still ignore arrays', () => {
    for (const name of ['export_gltf', 'export_obj', 'export_stl', 'export_3mf', 'export_step_ap242', 'export_iges'])
      expect(ARRAY_UNAWARE_COMMANDS.has(name)).toBe(false);
  });
});

describe('export_stl / export_obj / export_3mf over an instance array', () => {
  it('STL writes members x prototype triangles besides the document bodies', () => {
    const doc = arrayDoc();
    const base = baseTriangles(withBolt());
    const result = execute(doc, 'export_stl', {});
    expect((result.data as { triangleCount: number }).triangleCount).toBe(base + 12 * 12);
    expect(result.summary).toContain('1 instance array (12 members) expanded into the export');
    expect(result.summary).not.toContain('not included');
    expect(result.affected).toEqual([]);
    expectPure(doc, () => execute(doc, 'export_stl', {}));
  });

  it('OBJ writes one object per member, named by the member reference, with the member placement', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const result = execute(doc, 'export_obj', { upAxis: 'z', entityIds: [id] });
    const { text, triangleCount } = result.data as { text: string; triangleCount: number };
    expect(triangleCount).toBe(12 * 12);
    const objects = text.split('\n').filter((line) => line.startsWith('o '));
    expect(objects).toHaveLength(12);
    expect(objects[0]).toBe(`o ${instanceMemberId(id, 0)}`);
    // member 1 sits one step along x: its first vertex x is 105 + the box local min (box centred on its position)
    const xs = text
      .split('\n')
      .filter((l) => l.startsWith('v '))
      .map((l) => Number(l.split(' ')[1]));
    expect(Math.max(...xs)).toBeGreaterThan(200);
  });

  it('3MF writes one object per member; a member reference selects one body', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const all = execute(doc, 'export_3mf', { entityIds: [id] });
    expect((all.data as { objectCount: number }).objectCount).toBe(12);
    expect((all.data as { triangleCount: number }).triangleCount).toBe(144);
    const one = execute(doc, 'export_3mf', { entityIds: [instanceMemberId(id, 4)] });
    expect((one.data as { objectCount: number }).objectCount).toBe(1);
    expect((one.data as { objects: Array<{ name: string }> }).objects[0]?.name).toBe(instanceMemberId(id, 4));
  });

  it('an array id plus one of its members lists the member once; unknown references stay unknown', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const result = execute(doc, 'export_stl', { entityIds: [id, instanceMemberId(id, 0), `${id}#99`, 'ghost'] });
    expect((result.data as { triangleCount: number }).triangleCount).toBe(144);
    expect(result.summary).toContain(`Unknown ids skipped: ${id}#99, ghost`);
  });

  it('a selection that resolves to nothing exports nothing, not everything', () => {
    const doc = arrayDoc();
    const broken: CadDocument = {
      ...doc,
      instanceArrays: { [arrayIdOf(doc)]: { ...(doc.instanceArrays ?? {})[arrayIdOf(doc)]!, transforms: 'AAAA' } },
    };
    const result = execute(broken, 'export_stl', { entityIds: [arrayIdOf(doc)] });
    expect((result.data as { triangleCount: number }).triangleCount).toBe(0);
    expect(result.summary).toContain('1 instance array(s) skipped: undecodable transform table');
  });

  it.each([['export_stl'], ['export_obj'], ['export_3mf']])('%s refuses 10^6 members by budget before building any', (name) => {
    const huge = arrayDoc({ componentId: 'bolt', counts: [100, 100, 100], step: [10, 10, 10] });
    const started = Date.now();
    const result = execute(huge, name, {});
    expect(result.rejected).toBe(true);
    expect(result.summary).toContain('EXPORT_ARRAY_BUDGET');
    expect(result.document).toBe(huge);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('a document without arrays is untouched by the expansion', () => {
    const doc = withBolt();
    const result = execute(doc, 'export_stl', {});
    expect(result.summary).not.toContain('instance array');
  });
});

describe('export_gltf over an instance array', () => {
  it('gpu: one EXT_mesh_gpu_instancing node per array child, TRANSLATION count = members, ids are member references', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const { json, data, summary } = gltfOf(doc, { instancing: 'gpu', entityIds: [id] });
    const instanced = json.nodes.filter((node) => node.extensions?.['EXT_mesh_gpu_instancing'] !== undefined);
    expect(instanced).toHaveLength(1);
    expect(json.extensionsUsed).toContain('EXT_mesh_gpu_instancing');
    const attributes = instanced[0]?.extensions?.['EXT_mesh_gpu_instancing']?.attributes as Record<string, number>;
    expect(json.accessors[attributes['TRANSLATION'] as number]?.count).toBe(12);
    expect(instanced[0]?.extras).toMatchObject({ instanceCount: 12, llullIdRuns: [[`${id}#`, 0, 11]] });
    expect(data).toMatchObject({ triangleCount: 144, instanceCount: 12, instancedNodeCount: 1 });
    expect(summary).toContain('1 instance array (12 members) expanded');
  });

  it('gpu: rotated members get a ROTATION accessor and the scale a SCALE accessor', () => {
    const doc = arrayDoc({ ...GRID, rotation: [0.3, 0.5, 0.7], scale: [1, 2, 1.5] });
    const { json } = gltfOf(doc, { instancing: 'gpu', entityIds: [arrayIdOf(doc)] });
    const node = json.nodes.find((n) => n.extensions !== undefined);
    const attributes = node?.extensions?.['EXT_mesh_gpu_instancing']?.attributes as Record<string, number>;
    expect(Object.keys(attributes).sort()).toEqual(['ROTATION', 'SCALE', 'TRANSLATION']);
  });

  it('gpu: a member subset instances only those members', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const { json, data } = gltfOf(doc, { instancing: 'gpu', entityIds: [instanceMemberId(id, 2), instanceMemberId(id, 7)] });
    const node = json.nodes.find((n) => n.extensions !== undefined);
    expect(node?.extras).toMatchObject({ instanceCount: 2, llullIds: [`${id}#2`, `${id}#7`] });
    expect(data['instanceCount']).toBe(2);
  });

  it('gpu: whole-document export keeps the document bodies beside the instanced array', () => {
    const doc = arrayDoc();
    const { json, data } = gltfOf(doc, { instancing: 'gpu' });
    // the array node plus the document's own instance of the component
    expect(data['instancedNodeCount']).toBe(2);
    expect(json.nodes.length).toBeGreaterThan(1);
    expect(data['triangleCount']).toBe(baseTriangles(withBolt()) + 144);
  });

  it('gpu: a mirroring scale cannot be instanced and is expanded member by member', () => {
    const doc = arrayDoc({ ...GRID, scale: [-1, 1, 1] });
    const { json, data } = gltfOf(doc, { instancing: 'gpu', entityIds: [arrayIdOf(doc)] });
    expect(data['instancedNodeCount']).toBe(0);
    expect(json.nodes).toHaveLength(12);
    expect(data['triangleCount']).toBe(144);
  });

  it('expand (default): one node per member, identical members share one mesh', () => {
    const doc = arrayDoc();
    const { json, data } = gltfOf(doc, { entityIds: [arrayIdOf(doc)] });
    expect(json.nodes).toHaveLength(12);
    expect(json.nodes[0]?.extras).toMatchObject({ llullId: instanceMemberId(arrayIdOf(doc), 0) });
    expect(new Set((json as unknown as { nodes: Array<{ mesh: number }> }).nodes.map((node) => node.mesh)).size).toBe(1);
    expect(data['triangleCount']).toBe(144);
  });

  it('refuses by budget: expand over the triangle limit, gpu over the instance limit', () => {
    const huge = arrayDoc({ componentId: 'bolt', counts: [101, 100, 100], step: [10, 10, 10] });
    for (const params of [{}, { instancing: 'gpu' }]) {
      const result = execute(huge, 'export_gltf', params);
      expect(result.rejected, result.summary).toBe(true);
      expect(result.summary).toContain('EXPORT_ARRAY_BUDGET');
    }
  });

  it('a document without arrays is untouched', () => {
    const { summary } = gltfOf(withBolt(), { instancing: 'gpu' });
    expect(summary).not.toContain('instance array');
  });
});

describe('export_step_ap242 / export_iges over an instance array', () => {
  const kernelRun = (
    doc: CadDocument,
    name: string,
    params: Record<string, unknown>,
  ): { result: ReturnType<typeof execute>; fake: FakeXdeKernel } => {
    const fake = fakeXdeKernel();
    return { result: execute(doc, name, params, { ...defaultContext(), kernel: fake.kernel }), fake };
  };

  it('structured STEP writes one shared product and one placed occurrence per member', () => {
    const doc = arrayDoc();
    const id = arrayIdOf(doc);
    const { result, fake } = kernelRun(doc, 'export_step_ap242', { entityIds: [id], includeValidationProperties: false });
    expect(result.rejected, result.summary).toBeUndefined();
    const request = fake.requests[0];
    expect(request?.products).toHaveLength(1);
    expect(request?.occurrences).toHaveLength(12);
    expect(request?.occurrences[3]?.position).toEqual([5, 206, 7]);
    expect(result.summary).toContain('1 instance array (12 members) expanded');
  });

  it('a large array does not flood the summary with member ids (data keeps them all)', () => {
    const doc = arrayDoc({ componentId: 'bolt', counts: [5, 5, 1], step: [30, 30, 30] });
    const { result } = kernelRun(doc, 'export_step_ap242', { includeValidationProperties: false });
    expect(result.summary).toContain('(+6 more)');
    expect((result.data as { entityIds: string[] }).entityIds.filter((entry) => entry.includes('#'))).toHaveLength(25);
  });

  it('flat STEP and IGES write each member as a placed solid', () => {
    const doc = arrayDoc({ ...GRID, counts: [2, 1, 1] });
    const id = arrayIdOf(doc);
    const step = kernelRun(doc, 'export_step_ap242', { entityIds: [id], assembly: 'flat', includeValidationProperties: false });
    expect(step.fake.requests[0]?.products).toHaveLength(2);
    const iges = kernelRun(doc, 'export_iges', { entityIds: [id], mode: 'faces' });
    expect(iges.result.rejected, iges.result.summary).toBeUndefined();
    expect((iges.result.data as { solidCount: number }).solidCount).toBe(2);
    expect(iges.result.summary).toContain('1 instance array (2 members) expanded');
  });

  it.each(['export_step_ap242', 'export_iges'])('%s refuses more members than a file can be read back with, before writing', (name) => {
    const huge = arrayDoc({ componentId: 'bolt', counts: [101, 100, 1], step: [10, 10, 10] });
    const { result, fake } = kernelRun(huge, name, {});
    expect(result.rejected).toBe(true);
    expect(result.summary).toContain('EXPORT_ARRAY_BUDGET');
    expect(fake.requests).toHaveLength(0);
  });
});

describe('export_code over an instance array', () => {
  const codeOf = (doc: CadDocument, language: string): { text: string; summary: string; solidCount: number } => {
    const result = execute(doc, 'export_code', { language });
    expect(result.rejected, result.summary).toBeUndefined();
    const data = result.data as { text: string; solidCount: number };
    return { text: data.text, summary: result.summary, solidCount: data.solidCount };
  };

  it.each([['cadquery'], ['build123d'], ['openscad'], ['freecad']])('%s: one placed solid per member, the note says so', (language) => {
    const doc = arrayDoc({ ...GRID, counts: [3, 1, 1] });
    const bare = codeOf(withBolt(), language);
    const withArray = codeOf(doc, language);
    expect(withArray.solidCount).toBe(bare.solidCount + 3);
    expect(withArray.summary).toContain('1 instance array (3 members) written as per-member placements');
    expect(withArray.text.length).toBeGreaterThan(bare.text.length);
    expect(withArray.summary).not.toContain('not included');
  });

  it('placements differ per member (cadquery translate values of the grid origin and step)', () => {
    const { text } = codeOf(arrayDoc({ ...GRID, counts: [2, 1, 1] }), 'cadquery');
    expect(text).toContain('105');
  });

  it('a history document keeps its steps and still places the members', () => {
    const doc = arrayDoc({ ...GRID, counts: [2, 1, 1] });
    expect(doc.featureHistory.length).toBeGreaterThan(0);
    const { solidCount, summary } = codeOf(doc, 'cadquery');
    expect(solidCount).toBeGreaterThanOrEqual(2);
    expect(summary).toContain('(2 members)');
  });

  it('over the member limit no member is written and the note names the limit', () => {
    const { summary } = codeOf(arrayDoc({ componentId: 'bolt', counts: [50, 50, 1], step: [10, 10, 10] }), 'openscad');
    expect(summary).toContain('(2500 members) not exported to code: over the limit of 2000 members');
  });

  it('a document without arrays has no array note', () => {
    expect(codeOf(withBolt(), 'cadquery').summary).not.toContain('instance array');
  });
});

describe('undecodable arrays and other edges', () => {
  const broken = (doc: CadDocument): CadDocument => {
    const id = arrayIdOf(doc);
    return { ...doc, instanceArrays: { [id]: { ...(doc.instanceArrays ?? {})[id]!, transforms: 'AAAA' } } };
  };

  it('export_gltf (gpu and expand) skips an undecodable array with a note', () => {
    for (const instancing of ['gpu', 'expand']) {
      const { summary, json } = gltfOf(broken(arrayDoc()), { instancing });
      expect(summary).toContain('1 instance array(s) skipped: undecodable transform table');
      expect(json.nodes.some((node) => node.extras?.['llullIdRuns'] !== undefined)).toBe(false);
    }
  });

  it('export_code writes no member of an undecodable array', () => {
    const result = execute(broken(arrayDoc()), 'export_code', { language: 'cadquery' });
    expect(result.rejected).toBeUndefined();
    expect(result.summary).toContain('0 members');
  });

  it('export_gltf gpu with an array id only and an array whose component vanished writes no node for it', () => {
    const doc = arrayDoc();
    const orphan: CadDocument = { ...doc, components: {} };
    const { data } = gltfOf(orphan, { instancing: 'gpu', entityIds: [arrayIdOf(doc)] });
    expect(data['instancedNodeCount']).toBe(0);
  });
});
