import { afterEach, describe, it, expect } from 'vitest';
import { textOf } from '../helpers/applyToolCall';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { setGeometryKernel } from '@core/geometry/kernel';
import type { ImportShapesResult } from '@core/geometry/kernelPorts';
import {
  applyExchangeToolCall,
  buildExchangeToolDefinitions,
  type CadExchangePort,
  type ExchangeCommandResult,
  type ExchangeDeps,
  type ProgramRun,
} from '@protocol/exchangeTools';
import { shapeToolCallContent } from '@protocol/toolResult';
import { fakeKernel } from '../helpers/fakeKernel';
import { CENSUS, fakeExactKernel, importedSolid } from '../helpers/fakeExactKernel';

afterEach(() => setGeometryKernel(null));

interface Harness {
  deps: ExchangeDeps;
  port: CadExchangePort & { runCalls: Array<{ language: string; source: string }> };
  readCalls: Array<{ path: string; encoding: string }>;
  written: Array<{ fileName: string; base64: string }>;
  state: { doc: CadDocument };
  applied: Array<{ name: string; params: unknown }>;
}

interface HarnessOptions {
  withFiles?: boolean;
  allowCodeExecution?: boolean;
  run?: ProgramRun | Error;
  doc?: CadDocument;
}

const STEP_TEXT = 'ISO-10303-21;\nEND-ISO-10303-21;\n';
const TRIANGLE_BODY = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], name: 'Tri' };

function makeHarness(options: HarnessOptions = {}): Harness {
  const state = { doc: options.doc ?? createEmptyDocument() };
  const applied: Array<{ name: string; params: unknown }> = [];
  const runCalls: Harness['port']['runCalls'] = [];
  const readCalls: Harness['readCalls'] = [];
  const written: Harness['written'] = [];
  const run = options.run ?? { trace: { parameters: [], features: [] }, traced: true, log: '' };
  const port: Harness['port'] = {
    runCalls,
    runProgram: (request) => {
      runCalls.push(request);
      if (run instanceof Error) return Promise.reject(run);
      return Promise.resolve(run);
    },
  };
  const deps: ExchangeDeps = {
    port,
    files:
      options.withFiles === false
        ? null
        : {
            readExchangeFile: (path, encoding) => {
              readCalls.push({ path, encoding });
              return Promise.resolve(encoding === 'base64' ? Buffer.from(STEP_TEXT).toString('base64') : 'x = 1\n');
            },
            writeExchangeFile: (fileName, base64) => {
              written.push({ fileName, base64 });
              return Promise.resolve(`/exchange/${fileName}`);
            },
          },
    getDoc: () => state.doc,
    applyCommand: (name, params): ExchangeCommandResult => {
      applied.push({ name, params });
      const result = execute(state.doc, name, params);
      const isError = result.document === state.doc && result.affected.length === 0;
      state.doc = result.document;
      return { summary: result.summary, affected: result.affected, isError };
    },
    allowCodeExecution: options.allowCodeExecution ?? true,
  };
  return { deps, port, readCalls, written, state, applied };
}

function docWithBox(): CadDocument {
  return execute(createEmptyDocument(), 'add_box', { size: [1, 2, 3] }).document;
}

const STEP_BASE64 = Buffer.from(STEP_TEXT).toString('base64');

describe('buildExchangeToolDefinitions', () => {
  it('defines export_step, import_step, import_dwg and import_code with annotations', () => {
    const tools = buildExchangeToolDefinitions();
    expect(tools.map((t) => t.name)).toEqual(['export_step', 'import_step', 'import_dwg', 'import_code']);
    const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
    expect(byName.export_step?.annotations).toEqual({ idempotent: true });
    expect(byName.import_step?.annotations).toBeUndefined();
    expect(byName.import_code?.annotations).toEqual({ destructive: true });
    for (const tool of tools) {
      expect(tool.name).toMatch(/^[a-z][a-z0-9_]*$/);
      expect(tool.description.length).toBeGreaterThan(20);
      expect(tool.inputSchema.type).toBe('object');
    }
    expect(byName.import_code?.inputSchema.properties).toHaveProperty('mode');
    expect(byName.export_step?.inputSchema.properties).not.toHaveProperty('language');
  });
});

describe('applyExchangeToolCall routing', () => {
  it('returns null for a tool that is not an exchange tool', async () => {
    const h = makeHarness();
    expect(await applyExchangeToolCall('add_box', {}, h.deps)).toBeNull();
    expect(await applyExchangeToolCall('', {}, h.deps)).toBeNull();
  });
  it('returns null for a non-exchange tool even without a port', async () => {
    const h = makeHarness();
    expect(await applyExchangeToolCall('add_box', {}, { ...h.deps, port: null })).toBeNull();
  });
  it('import_code reports how to enable the Python bridge when the port is null', async () => {
    const h = makeHarness();
    const result = await applyExchangeToolCall('import_code', {}, { ...h.deps, port: null });
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('LLULL_PYTHON');
    expect(textOf(result)).toContain('import_code');
  });
  it('STEP needs no Python: export_step and import_step run with the port null', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    const exported = await applyExchangeToolCall('export_step', { save: false }, { ...h.deps, port: null });
    expect(exported?.isError).toBe(false);
    setGeometryKernel(fakeExactKernel({ imported: { solids: [importedSolid()], census: CENSUS, skipped: [] } }).kernel);
    const imported = await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64 }, { ...h.deps, port: null });
    expect(imported?.isError).toBe(false);
  });
});

describe('export_step', () => {
  it('writes the STEP with the exact kernel, saves it and returns the bytes in data, never in the summary', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    const result = await applyExchangeToolCall('export_step', { name: 'my part' }, h.deps);
    expect(result?.isError).toBe(false);
    const text = textOf(result);
    expect(text).toContain('export_step: 1 solid(s) → my_part.step');
    expect(text).toContain('exact B-rep via the OCC kernel');
    expect(text).toContain('saved to /exchange/my_part.step');
    expect(result?.summary).not.toContain(STEP_BASE64);
    expect(result?.data).toMatchObject({
      format: 'step',
      fileName: 'my_part.step',
      savedTo: '/exchange/my_part.step',
      stepBase64: STEP_BASE64,
    });
    expect(h.written).toEqual([{ fileName: 'my_part.step', base64: STEP_BASE64 }]);
    expect(h.port.runCalls).toEqual([]);
    // Export never changes the document.
    expect(h.applied).toEqual([]);
  });
  it('defaults the file name and ignores a language argument', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    expect((await applyExchangeToolCall('export_step', { language: 'build123d' }, h.deps))?.isError).toBe(false);
    expect(h.written[0]?.fileName).toBe('model.step');
  });
  it('does not write a file when save is false and says the data is returned', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    const result = await applyExchangeToolCall('export_step', { save: false }, h.deps);
    expect(h.written).toEqual([]);
    expect(textOf(result)).toContain('returned as data.stepBase64');
    expect(result?.data).not.toHaveProperty('savedTo');
    expect(result?.data).toHaveProperty('stepBase64');
  });
  it('returns the data without saving when the server has no exchange directory', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox(), withFiles: false });
    const result = await applyExchangeToolCall('export_step', {}, h.deps);
    expect(result?.isError).toBe(false);
    expect(textOf(result)).toContain('returned as data.stepBase64');
  });
  it('fails with the kernel command summary when the model has no 3D solids, or there is no kernel', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const empty = await applyExchangeToolCall('export_step', {}, makeHarness().deps);
    expect(empty?.isError).toBe(true);
    expect(textOf(empty)).toMatch(/^export_step: /);
    setGeometryKernel(null);
    const none = await applyExchangeToolCall('export_step', {}, makeHarness({ doc: docWithBox() }).deps);
    expect(none?.isError).toBe(true);
    expect(textOf(none)).toContain('geometry kernel not available');
  });
  it('turns a failed save into an isError result', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    const files = {
      readExchangeFile: () => Promise.reject(new Error('unused')),
      writeExchangeFile: () => Promise.reject(new Error('disk full')),
    };
    const result = await applyExchangeToolCall('export_step', {}, { ...h.deps, files });
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('export_step failed: disk full');
  });
  it('treats non-object arguments as empty', async () => {
    setGeometryKernel(fakeKernel({ step: STEP_TEXT }));
    const h = makeHarness({ doc: docWithBox() });
    expect((await applyExchangeToolCall('export_step', null, h.deps))?.isError).toBe(false);
    expect((await applyExchangeToolCall('export_step', 'x', h.deps))?.isError).toBe(false);
  });
});

describe('import_step', () => {
  const twoSolids: ImportShapesResult = {
    solids: [importedSolid({ brep: 'a', name: 'Tri', color: '#112233' }), importedSolid({ brep: 'b', validAfterHeal: false })],
    census: { ...CENSUS, solids: 2 },
    skipped: [],
  };
  const useKernel = (imported: ImportShapesResult | null = twoSolids): ReturnType<typeof fakeExactKernel> => {
    const fake = fakeExactKernel({ imported });
    setGeometryKernel(fake.kernel);
    return fake;
  };

  it('meshes the file with tessellate_step and lands the bodies through import_mesh, invalid solids included', async () => {
    const fake = useKernel();
    const h = makeHarness();
    const result = await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64 }, h.deps);
    expect(result?.isError).toBe(false);
    expect(fake.imports.map((call) => call.text)).toEqual([STEP_TEXT]);
    expect(h.applied.map((call) => call.name)).toEqual(['import_mesh']);
    const bodies = (h.applied[0]?.params as { bodies: Array<{ name?: string; color?: string }> }).bodies;
    expect(bodies.map((body) => [body.name, body.color])).toEqual([
      ['Tri', '#112233'],
      [undefined, undefined],
    ]);
    const text = textOf(result);
    expect(text).toContain('import_step: Imported 2 mesh bodies');
    expect(text).toContain('Meshed as read (the solid fails BRepCheck after healing): mesh-1.2.');
    expect(
      bodies.every((body) => !('solid' in body)),
      'import_mesh gets plain bodies',
    ).toBe(true);
    expect(result?.affected).toHaveLength(2);
    expect(text).toContain('Affected entity ids:');
    expect(h.state.doc.order).toHaveLength(2);
  });
  it('passes chordTolerance to tessellate_step', async () => {
    useKernel();
    const h = makeHarness({ doc: { ...createEmptyDocument(), units: 'm' } });
    const result = await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64, chordTolerance: 0.002 }, h.deps);
    expect(result?.isError).toBe(false);
    expect(h.state.doc.order).toHaveLength(2);
  });
  it('reads the file from the exchange directory when given a path, inline data first', async () => {
    useKernel();
    const h = makeHarness();
    expect((await applyExchangeToolCall('import_step', { path: 'parts/a.step' }, h.deps))?.isError).toBe(false);
    expect(h.readCalls).toEqual([{ path: 'parts/a.step', encoding: 'base64' }]);
    await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64, path: 'x.step' }, h.deps);
    expect(h.readCalls).toHaveLength(1);
  });
  it('errors when neither stepBase64 nor path is given, or a path without an exchange directory', async () => {
    useKernel();
    const none = makeHarness();
    expect(textOf(await applyExchangeToolCall('import_step', {}, none.deps))).toContain('import_step failed: provide stepBase64 or path');
    expect(none.applied).toEqual([]);
    const noDir = await applyExchangeToolCall('import_step', { path: 'a.step' }, makeHarness({ withFiles: false }).deps);
    expect(noDir?.isError).toBe(true);
    expect(textOf(noDir)).toContain('LLULL_EXCHANGE_DIR');
  });
  it('reports the coded refusal of tessellate_step and changes nothing', async () => {
    useKernel({ error: 'unreadable', detail: 'not a STEP file' });
    const h = makeHarness();
    const result = await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64 }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('import_step: KRN_STEP_UNREADABLE — not a STEP file');
    expect(textOf(result)).toContain('Error KRN_STEP_UNREADABLE');
    expect(h.applied).toEqual([]);
    expect(h.state.doc.order).toEqual([]);
  });
  it('needs the exact kernel', async () => {
    setGeometryKernel(fakeKernel());
    const result = await applyExchangeToolCall('import_step', { stepBase64: STEP_BASE64 }, makeHarness().deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('KRN_NO_EXACT_KERNEL');
  });
});

describe('import_code', () => {
  const traced: ProgramRun = {
    traced: true,
    log: '',
    trace: {
      parameters: [{ name: 'w', expression: '5' }],
      features: [{ command: 'add_sphere', ref: 'f1', params: { radius: { value: 2, expression: 'w' } } }],
    },
  };
  it('refuses to run Python unless the host opted in', async () => {
    const h = makeHarness({ allowCodeExecution: false, run: traced });
    const result = await applyExchangeToolCall('import_code', { code: 'x = 1' }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('LLULL_ALLOW_CODE_EXECUTION');
    expect(h.port.runCalls).toEqual([]);
    expect(h.applied).toEqual([]);
  });
  it('runs a traced script and rebuilds the model through apply_code_trace (replace by default)', async () => {
    const h = makeHarness({ run: traced });
    const result = await applyExchangeToolCall('import_code', { code: 'print(1)' }, h.deps);
    expect(result?.isError).toBe(false);
    expect(h.port.runCalls).toEqual([{ language: 'cadquery', source: 'print(1)' }]);
    expect(h.applied[0]?.name).toBe('apply_code_trace');
    expect(h.applied[0]?.params).toEqual({ trace: traced.trace, mode: 'replace' });
    const text = textOf(result);
    expect(text).toContain('import_code (cadquery, parametric (feature history + parameters rebuilt))');
    expect(text).toContain('apply_code_trace (replace)');
    expect(h.state.doc.parameters.w?.value).toBe(5);
    expect(h.state.doc.order).toHaveLength(1);
  });
  it('describes a non-llull script as a mesh fallback and passes mode and language', async () => {
    const h = makeHarness({
      run: {
        traced: false,
        log: 'hello from script\n',
        trace: { parameters: [], features: [{ command: 'import_mesh', ref: 'f1', params: { bodies: [TRIANGLE_BODY] } }] },
      },
      doc: docWithBox(),
    });
    const result = await applyExchangeToolCall('import_code', { code: 'x', language: 'build123d', mode: 'append' }, h.deps);
    expect(result?.isError).toBe(false);
    expect(h.port.runCalls[0]?.language).toBe('build123d');
    expect(h.applied[0]?.params).toMatchObject({ mode: 'append' });
    const text = textOf(result);
    expect(text).toContain('non-llull script: result shapes imported as meshes');
    expect(text).toContain('Script output: hello from script');
    expect(h.state.doc.order).toHaveLength(2);
  });
  it('rejects an unknown mode instead of silently replacing the model', async () => {
    const h = makeHarness({ run: traced });
    const result = await applyExchangeToolCall('import_code', { code: 'x', mode: 'merge' }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('import_code CMD_INVALID_PARAMS: invalid params — mode:');
    expect(textOf(result)).toContain('(got "merge")');
    expect(result?.error).toMatchObject({ code: 'CMD_INVALID_PARAMS', paths: ['mode'] });
    expect(h.port.runCalls).toHaveLength(0);
    expect(h.applied).toHaveLength(0);
  });
  it('defaults to replace when mode is omitted', async () => {
    const h = makeHarness({ run: traced });
    await applyExchangeToolCall('import_code', { code: 'x' }, h.deps);
    expect(h.applied[0]?.params).toMatchObject({ mode: 'replace' });
  });
  it('reads the script from the exchange directory by path', async () => {
    const h = makeHarness({ run: traced });
    await applyExchangeToolCall('import_code', { path: 'scripts/model.py' }, h.deps);
    expect(h.readCalls).toEqual([{ path: 'scripts/model.py', encoding: 'utf8' }]);
    expect(h.port.runCalls[0]?.source).toBe('x = 1\n');
  });
  it('errors when neither code nor path is provided', async () => {
    const h = makeHarness({ run: traced });
    const result = await applyExchangeToolCall('import_code', {}, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('import_code failed: provide code or path');
  });
  it('rejects an unsupported language before running anything', async () => {
    const h = makeHarness({ run: traced });
    const result = await applyExchangeToolCall('import_code', { code: 'x', language: 'openscad' }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('import_code CMD_INVALID_PARAMS: invalid params — language:');
    expect(textOf(result)).toContain('"cadquery"|"build123d"');
    expect(h.port.runCalls).toEqual([]);
  });
  it('is an error when the trace produces no solids, and the document is unchanged', async () => {
    const h = makeHarness({
      run: { traced: true, log: '', trace: { parameters: [], features: [{ command: 'clear_document', params: {} }] } },
    });
    const result = await applyExchangeToolCall('import_code', { code: 'x' }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('not allowed in a code trace');
    expect(h.state.doc.order).toEqual([]);
  });
  it('turns a port exception into an isError result', async () => {
    const h = makeHarness({ run: new Error('SyntaxError: bad') });
    const result = await applyExchangeToolCall('import_code', { code: 'x' }, h.deps);
    expect(result?.isError).toBe(true);
    expect(textOf(result)).toContain('import_code failed: SyntaxError: bad');
  });
  it('stringifies non-Error exceptions', async () => {
    const h = makeHarness();
    h.port.runProgram = () => Promise.reject('plain string failure');
    const result = await applyExchangeToolCall('import_code', { code: 'x' }, h.deps);
    expect(textOf(result)).toContain('import_code failed: plain string failure');
  });
});

describe('shapeToolCallContent code blocks', () => {
  it('puts a format:"code" text in its own verbatim block, not inside the JSON block', () => {
    const source = 'x = 1\nprint("hi")\n';
    const shaped = shapeToolCallContent({
      summary: 'export_code ok',
      affected: [],
      isError: false,
      data: { format: 'code', language: 'cadquery', text: source },
    });
    expect(shaped.content).toHaveLength(3);
    expect(shaped.content[0]?.text).toBe('export_code ok');
    const json = shaped.content[1]!.text;
    expect(json.startsWith('```json')).toBe(true);
    expect(json).not.toContain('print');
    expect(json).toContain('(source code in the next block)');
    expect(json).toContain('"language":"cadquery"');
    expect(shaped.content[2]?.text).toBe(source);
    expect(shaped.structuredContent).toMatchObject({ text: source });
    expect(shaped.isError).toBe(false);
  });
  it('keeps ordinary data records and non-code formats in the JSON block only', () => {
    const plain = shapeToolCallContent({ summary: 's', affected: ['a'], isError: false, data: { format: 'step', text: 'not code' } });
    expect(plain.content.map((c) => c.text)).toHaveLength(3);
    expect(plain.content[2]?.text).toContain('"text":"not code"');
    const noText = shapeToolCallContent({ summary: 's', affected: [], isError: false, data: { format: 'code', text: 5 } });
    expect(noText.content).toHaveLength(2);
    const array = shapeToolCallContent({ summary: 's', affected: [], isError: false, data: [1, 2] });
    expect(array.content).toHaveLength(2);
    expect(array.structuredContent).toEqual({ data: [1, 2] });
    const nullData = shapeToolCallContent({ summary: 's', affected: [], isError: false, data: null });
    expect(nullData.content).toHaveLength(2);
  });
  it('applies to the real export_code result through applyToolCall', async () => {
    const { applyToolCall } = await import('../helpers/applyToolCall');
    const doc = docWithBox();
    const result = applyToolCall(doc, 'export_code', { language: 'openscad' });
    expect(result.isError).toBe(false);
    const last = result.content.at(-1)!.text;
    expect(last).toContain('cube([1, 2, 3], center = true)');
    expect(result.content.some((c) => c.text.startsWith('```json') && !c.text.includes('cube('))).toBe(true);
    expect(result.document).toBe(doc);
  });
});
