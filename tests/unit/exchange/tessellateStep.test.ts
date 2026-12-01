/** tessellate_step over a scripted exact kernel: bodies with names / colours in the document unit, invalid solids still meshed, refusals by code. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { ImportShapesResult } from '@core/geometry/kernelPorts';
import type { ImportedExchange, ImportExchangeResult } from '@core/geometry/kernelExchange';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { textToBase64 } from '@lib/base64';
import { CENSUS, fakeExactKernel, importedSolid } from '../../helpers/fakeExactKernel';
import { TETRA } from '../../helpers/fakeKernel';
import { fakeXdeKernel, importedBody } from '../../helpers/fakeXdeKernel';

const STEP = 'ISO-10303-21;\nHEADER;\nENDSEC;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n';
const ctxOf = (kernel: GeometryKernel | null): ExecutionContext => ({ ...defaultContext(), kernel });

interface Data {
  bodies: Array<{ solid: number; name?: string; color?: string; positions: number[]; indices: number[] }>;
  invalid: number[];
  untessellated: number[];
  skipped: string[];
  triangles: number;
  chordTolerance: number;
}
const dataOf = (result: CommandResult): Data => result.data as Data;

const imported = (...solids: ReturnType<typeof importedSolid>[]): ImportShapesResult => ({
  solids,
  census: { ...CENSUS, solids: solids.length },
  skipped: ['1 free wire'],
});

function run(
  result: ImportShapesResult | null,
  params: Record<string, unknown> = { text: STEP },
  doc = createEmptyDocument(),
): CommandResult {
  return execute(doc, 'tessellate_step', params, ctxOf(fakeExactKernel({ imported: result }).kernel));
}

describe('tessellate_step', () => {
  it('returns one body per solid with the file names and colours, meshes an invalid solid and changes nothing', () => {
    const doc = createEmptyDocument();
    const before = structuredClone(doc);
    const result = run(
      imported(importedSolid({ brep: 'one', name: 'Bracket', color: '#ff0000' }), importedSolid({ brep: 'two', validAfterHeal: false })),
      { stepBase64: textToBase64(STEP) },
      doc,
    );
    expect(result.document).toBe(doc);
    expect(doc).toEqual(before);
    expect(result.affected).toEqual([]);
    const data = dataOf(result);
    expect(data.bodies).toEqual([
      { solid: 1, name: 'Bracket', color: '#ff0000', positions: [...TETRA.positions], indices: [...TETRA.indices] },
      { solid: 2, positions: [...TETRA.positions], indices: [...TETRA.indices] },
    ]);
    expect(data.invalid).toEqual([2]);
    expect(data.untessellated).toEqual([]);
    expect(data.skipped).toEqual(['1 free wire']);
    expect(data.triangles).toBe(8);
    expect(result.summary).toBe(
      'tessellate_step: 2 bodies, 8 triangles at chord 0.05 mm; 1 item(s) skipped. 1 solid(s) fail BRepCheck after healing (data.invalid) and were meshed as read.',
    );
  });

  it('applies a given name with numeric suffixes and the default chord in the document unit', () => {
    const doc = { ...createEmptyDocument(), units: 'm' as const };
    const data = dataOf(run(imported(importedSolid({ brep: 'a' }), importedSolid({ brep: 'b' })), { text: STEP, name: 'part' }, doc));
    expect(data.bodies.map((body) => body.name)).toEqual(['part 1', 'part 2']);
    expect(data.chordTolerance).toBeCloseTo(0.00005, 12);
    expect(dataOf(run(imported(importedSolid()), { text: STEP, chordTolerance: 0.2 })).chordTolerance).toBe(0.2);
  });

  it('reports the solids the kernel cannot mesh and refuses when none could be', () => {
    const fake = fakeExactKernel({ imported: imported(importedSolid({ brep: 'a' })) });
    const kernel: GeometryKernel = { ...fake.kernel, evaluate: () => null };
    const doc = createEmptyDocument();
    const result = execute(doc, 'tessellate_step', { text: STEP }, ctxOf(kernel));
    expect(result.document).toBe(doc);
    expect(result.error?.code).toBe('KRN_STEP_NO_SOLID');
    expect(result.data).toBeUndefined();
  });

  it.each<[string, ImportShapesResult | null, string]>([
    ['unreadable', { error: 'unreadable', detail: 'bad file' }, 'KRN_STEP_UNREADABLE'],
    ['no answer', null, 'KRN_STEP_UNREADABLE'],
    ['tessellated only', { error: 'tessellated_only', detail: 'TESSELLATED_SOLID' }, 'KRN_STEP_TESSELLATED_ONLY'],
    ['no solid', { error: 'no_solid', detail: '2 open shells' }, 'KRN_STEP_NO_SOLID'],
  ])('refuses %s with %s', (_label, result, code) => {
    const doc = createEmptyDocument();
    const refused = run(result, { text: STEP }, doc);
    expect(refused.document).toBe(doc);
    expect(refused.error?.code).toBe(code);
    expect(refused.summary).toContain(`tessellate_step: ${code}`);
  });

  it('refuses both or neither input, empty content and a kernel without the exact reader', () => {
    const doc: CadDocument = createEmptyDocument();
    for (const params of [{}, { text: STEP, stepBase64: textToBase64(STEP) }])
      expect(run(imported(importedSolid()), params, doc).error?.code).toBe('CMD_INVALID_PARAMS');
    expect(run(imported(importedSolid()), { text: '  ' }, doc).error?.code).toBe('KRN_STEP_UNREADABLE');
    const mesh = fakeExactKernel({ exact: false, name: 'manifold' });
    expect(execute(doc, 'tessellate_step', { text: STEP }, ctxOf(mesh.kernel)).error?.code).toBe('KRN_NO_EXACT_KERNEL');
    expect(execute(doc, 'tessellate_step', { text: STEP }, ctxOf(null)).rejected).toBe(true);
  });
});

describe('tessellate_step over a product tree', () => {
  // TETRA vertex 1 is (1, 0, 0): placed by a matrix it shows where the occurrence went
  const solid = (extra: Partial<ReturnType<typeof importedBody>> = {}): ReturnType<typeof importedBody> => importedBody('{}', extra);
  const translate = (x: number): number[] => [1, 0, 0, x, 0, 1, 0, 0, 0, 0, 1, 0];
  const mirror = [-1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0];
  const tree: ImportedExchange = {
    solids: [solid({ name: 'Bolt', color: '#00ff00' }), solid({ name: 'Sheet', sheet: true, validAfterHeal: false })],
    census: { ...CENSUS, solids: 1 },
    skipped: [],
    products: [
      { name: 'Asm', assembly: true, layers: [], solids: [] },
      { name: 'Bolt', assembly: false, color: '#00ff00', layers: [], solids: [0] },
      { name: 'Skin', assembly: false, layers: [], solids: [1] },
    ],
    occurrences: [
      { parent: 0, product: 1, name: 'bolt-a', matrix: translate(100) },
      { parent: 0, product: 1, name: 'Bolt', matrix: mirror },
      { parent: 0, product: 2, name: 'skin', matrix: translate(0) },
    ],
    roots: [0],
  };
  const runTree = (read: ImportExchangeResult | null, doc: CadDocument = createEmptyDocument()): CommandResult =>
    execute(doc, 'tessellate_step', { text: STEP }, ctxOf(fakeXdeKernel({ stepImport: read }).kernel));

  it('flattens every occurrence to world space, names after the product (not the generated occurrence label), mirrors the winding, keeps sheets', () => {
    const fake = fakeXdeKernel({ stepImport: tree });
    const result = execute(createEmptyDocument(), 'tessellate_step', { text: STEP }, ctxOf(fake.kernel));
    expect(fake.imports[0]?.options).toMatchObject({ sheets: true, heal: true, sew: true });
    const data = dataOf(result);
    expect(data.bodies.map((body) => [body.name, body.color, body.positions.slice(3, 6)])).toEqual([
      ['Bolt', '#00ff00', [101, 0, 0]],
      ['Bolt', '#00ff00', [-1, 0, 0]],
      ['Sheet', undefined, [1, 0, 0]],
    ]);
    expect(data.bodies.map((body) => body.solid)).toEqual([1, 1, 2]);
    expect([0, 1, 2].map((k) => data.bodies[k]?.positions.slice(6, 9))).toEqual([
      [100, 1, 0],
      [0, 1, 0],
      [0, 1, 0],
    ]);
    expect(data.bodies[0]?.indices.slice(0, 3)).toEqual([0, 1, 2]);
    expect(data.bodies[1]?.indices.slice(0, 3)).toEqual([0, 2, 1]);
    expect(data.invalid).toEqual([]);
    expect((result.data as { sheets: number[] }).sheets).toEqual([2]);
    expect(data.triangles).toBe(12);
    expect(result.summary).toContain('1 open shell(s) / loose face set(s) meshed as sheets');
  });

  it('falls back to the occurrence name for an unnamed product, numbered across its solids', () => {
    const unnamed: ImportedExchange = {
      ...tree,
      solids: [solid({ name: '' }), solid({ name: '' })],
      products: [tree.products[0]!, { name: '', assembly: false, layers: [], solids: [0, 1] }],
      occurrences: [{ parent: 0, product: 1, name: 'left-arm', matrix: translate(0) }],
    };
    expect(dataOf(runTree(unnamed)).bodies.map((body) => body.name)).toEqual(['left-arm 1', 'left-arm 2']);
  });

  it('scales the millimetre tree into the document unit', () => {
    const data = dataOf(runTree(tree, { ...createEmptyDocument(), units: 'm' }));
    expect(data.bodies[0]?.positions.slice(3, 6)).toEqual([0.101, 0, 0]);
  });

  it('composes nested placements outer · inner, and two mirrors keep the winding', () => {
    const turnAndShift = [0, -1, 0, 10, 1, 0, 0, 0, 0, 0, 1, 0]; // +90° about z, then +10 along x
    const nested: ImportedExchange = {
      ...tree,
      products: [...tree.products, { name: 'Sub', assembly: true, layers: [], solids: [] }],
      occurrences: [
        { parent: 0, product: 3, name: 'sub', matrix: turnAndShift },
        { parent: 0, product: 3, name: 'sub-mirrored', matrix: mirror },
        { parent: 3, product: 1, name: 'deep', matrix: translate(5) },
        { parent: 3, product: 1, name: 'deep-mirrored', matrix: mirror },
      ],
    };
    const data = dataOf(runTree(nested));
    // TETRA vertex 1 = (1, 0, 0); body order follows the occurrence walk
    expect(data.bodies.map((body) => [body.name, body.positions.slice(3, 6), body.indices.slice(0, 3)])).toEqual([
      ['Bolt', [10, 6, 0], [0, 1, 2]], // R·((1,0,0) + (5,0,0)) + (10,0,0)
      ['Bolt', [10, -1, 0], [0, 2, 1]], // R·M·(1,0,0) + (10,0,0): one mirror flips the winding
      ['Bolt', [-6, 0, 0], [0, 2, 1]], // M·((1,0,0) + (5,0,0))
      ['Bolt', [1, 0, 0], [0, 1, 2]], // M·M = identity: the winding is kept
    ]);
  });

  it('refuses a cyclic tree, a tree deeper than 64 levels and a tree placing more bodies than the import limit', () => {
    const cyclic: ImportedExchange = {
      ...tree,
      occurrences: [...tree.occurrences, { parent: 1, product: 0, name: 'loop', matrix: translate(0) }],
    };
    expect(runTree(cyclic).error?.code).toBe('KRN_STEP_UNREADABLE');
    expect(runTree(cyclic).summary).toContain('contains itself');
    const chain: ImportedExchange = {
      ...tree,
      products: [
        ...Array.from({ length: 70 }, (_, k) => ({ name: `L${k}`, assembly: true, layers: [], solids: [] as number[] })),
        { name: 'Leaf', assembly: false, layers: [], solids: [0] },
      ],
      occurrences: Array.from({ length: 70 }, (_, k) => ({ parent: k, product: k + 1, name: '', matrix: translate(0) })),
      roots: [0],
    };
    expect(runTree(chain).summary).toContain('deeper than 64 levels');
    const wide: ImportedExchange = {
      ...tree,
      occurrences: Array.from({ length: 10_001 }, () => ({ parent: 0, product: 1, name: '', matrix: translate(0) })),
    };
    expect(runTree(wide).error?.code).toBe('KRN_IMPORT_TOO_LARGE');
  });

  it('stays linear on hostile trees: a doubling diamond chain with empty leaves, and 50,000 flat occurrences', () => {
    // 40 assemblies each using the next twice, ending in a product with no solid: 2^40 paths, none of them placing anything
    const diamond: ImportedExchange = {
      ...tree,
      products: [
        ...Array.from({ length: 41 }, (_, k) => ({ name: `D${k}`, assembly: k < 40, layers: [], solids: [] as number[] })),
        ...tree.products,
      ],
      occurrences: Array.from({ length: 40 }, (_, k) => [
        { parent: k, product: k + 1, name: 'a', matrix: translate(0) },
        { parent: k, product: k + 1, name: 'b', matrix: translate(1) },
      ]).flat(),
      roots: [0, 42],
    };
    const started = Date.now();
    const pruned = dataOf(runTree(diamond));
    expect(pruned.bodies.map((body) => body.name)).toEqual(['Bolt']); // root 42 is the 'Bolt' part; the empty diamond is pruned
    const flat: ImportedExchange = {
      ...tree,
      occurrences: Array.from({ length: 50_000 }, () => ({ parent: 0, product: 1, name: 'b', matrix: translate(0) })),
    };
    expect(runTree(flat).error?.code).toBe('KRN_IMPORT_TOO_LARGE');
    expect(Date.now() - started, 'pruned and bounded, not exponential').toBeLessThan(5_000);
  });

  it('meshes a very large solid at diagonal / 1e6 instead of the asked chord, and refuses over the triangle budget', () => {
    const fake = fakeXdeKernel({ stepImport: { ...tree, roots: [1], occurrences: [] } });
    const chords: number[] = [];
    const kernel: GeometryKernel = {
      ...fake.kernel,
      shapeBounds: () => ({ min: [0, 0, 0], max: [200_000, 0, 0] }),
      honoursTessellationOptions: true,
      tessellate: (shape, options) => {
        chords.push(options?.linearDeflection ?? Number.NaN);
        return fake.kernel.tessellate(shape, options);
      },
    };
    const result = execute(createEmptyDocument(), 'tessellate_step', { text: STEP }, ctxOf(kernel));
    expect(chords[0]).toBeCloseTo(0.2, 6);
    expect((result.data as { coarsened: unknown[] }).coarsened).toEqual([{ solid: 1, chordTolerance: expect.closeTo(0.2, 6) as unknown }]);
    expect(result.summary).toContain('meshed at a coarser chord');
    const huge: GeometryKernel = {
      ...kernel,
      tessellate: () => ({ positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: Array.from({ length: 6_000_003 }, (_, k) => k % 3) }),
    };
    const refused = execute(createEmptyDocument(), 'tessellate_step', { text: STEP }, ctxOf(huge));
    expect(refused.error?.code).toBe('KRN_IMPORT_TOO_LARGE');
    expect(refused.summary).toContain('MAX_IMPORT_TRIANGLES');
  });
});
