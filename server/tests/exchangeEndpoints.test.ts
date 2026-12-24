/**
 * HTTP end-to-end tests for the CAD-exchange surface:
 *   GET /export/step, POST /exchange export_step / import_step / import_code (the CLI's --app / --server path).
 * STEP runs on the exact kernel (LC2): its suites install the native llull-kernel; import_code runs the CadQuery bridge.
 *
 * index.ts reads LLULL_* env at import time, so each scenario loads a fresh module graph
 * (vi.resetModules) with the environment it needs.
 */

import { describe, it, expect, afterEach, afterAll, beforeAll, vi } from 'vitest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createNativeTestKernel, nativeKernelBinary } from './kernelTestSupport';
import request from 'supertest';
import type { Express } from 'express';
import { CADQUERY_PYTHON, parseBuffer, probePython } from './exchangeTestSupport';
import { exchangeToolDefinitions } from '../src/cli/exchange';
import { requireTool } from '../../tests/requireTool';

const hasCadQuery = probePython(CADQUERY_PYTHON).cadquery !== null;
const hasKernel = nativeKernelBinary !== null;

interface LoadedServer {
  app: Express;
  applyCommand: (name: string, params: unknown) => { affected: string[]; isError: boolean; data?: { text?: string } };
  getLiveDoc: () => { entities: Record<string, { kind: string; name?: string }> };
  reset: () => void;
}

async function loadServer(env: Record<string, string | undefined>): Promise<LoadedServer> {
  vi.resetModules();
  const keys = ['LLULL_PYTHON', 'LLULL_PYTHON_BUILD123D', 'LLULL_ALLOW_CODE_EXECUTION', 'LLULL_EXCHANGE_DIR'];
  for (const key of keys) vi.stubEnv(key, env[key]);
  vi.stubEnv('LLULL_KERNEL', 'manifold'); // no exact kernel unless a test installs one (withNativeKernel)
  const { app } = await import('../src/index');
  const bus = await import('../src/live/commandBus');
  const live = await import('../src/live/liveDocument');
  const { installGeometryKernel } = await import('../src/kernel/geometryKernel');
  await installGeometryKernel();
  const reset = (): void => {
    live._resetLiveDoc();
    bus._resetHistory();
  };
  reset();
  return {
    app,
    applyCommand: bus.applyCommand as LoadedServer['applyCommand'],
    getLiveDoc: live.getLiveDoc as unknown as LoadedServer['getLiveDoc'],
    reset,
  };
}

/** Pay the cold transform of the server graph once, under a generous hook timeout. */
beforeAll(async () => {
  await import('../src/index');
  await import('../src/kernel/geometryKernel');
}, 120_000);

afterEach(() => {
  vi.unstubAllEnvs();
});

function seedPlateWithHole(server: LoadedServer): void {
  const plate = server.applyCommand('add_box', { size: [40, 20, 8], position: [0, 0, 4], color: '#336699' });
  const hole = server.applyCommand('add_cylinder', { radius: 4, height: 20, position: [0, 0, 4] });
  const cut = server.applyCommand('boolean', { op: 'subtract', a: plate.affected[0], b: hole.affected[0] });
  expect(cut.isError).toBe(false);
  expect(cut.affected).toHaveLength(1);
  server.applyCommand('set_entity_name', { id: cut.affected[0], name: 'Base plate' });
}

/** Install the native exact kernel in the freshly loaded server graph (its own module instance of the kernel slot). */
async function withNativeKernel(): Promise<{ dispose: () => void }> {
  const kernel = createNativeTestKernel();
  const { setGeometryKernel } = await import('@core/geometry/kernel');
  setGeometryKernel(kernel);
  return kernel;
}

describe('GET /export/step without the exact kernel', () => {
  it('returns 503 with the kernel refusal, whatever LLULL_PYTHON says', async () => {
    for (const python of ['off', CADQUERY_PYTHON]) {
      const server = await loadServer({ LLULL_PYTHON: python });
      server.applyCommand('add_box', { size: [10, 10, 10] });
      const res = await request(server.app).get('/export/step');
      expect(res.status).toBe(503);
      expect(res.body.error).toMatch(/^export_step: /);
      expect(res.body.error).not.toMatch(/Python/);
    }
  });
});

describe.skipIf(requireTool('native:llull-kernel', hasKernel))('GET /export/step with the exact kernel (no Python)', () => {
  it('returns a real STEP file as an attachment, with analytic faces and the entity name', async () => {
    const server = await loadServer({ LLULL_PYTHON: 'off' });
    const kernel = await withNativeKernel();
    try {
      seedPlateWithHole(server);
      const res = await request(server.app).get('/export/step').query({ name: 'plate' }).buffer(true).parse(parseBuffer);
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe('model/step');
      expect(res.headers['content-disposition']).toBe('attachment; filename="plate.step"');
      const body = res.body as Buffer;
      expect(Number(res.headers['content-length'])).toBe(body.length);
      expect(body.subarray(0, 13).toString('utf8')).toBe('ISO-10303-21;');
      expect(body.toString('utf8')).toMatch(/CYLINDRICAL_SURFACE/);
      expect(body.toString('utf8')).toContain('Base plate');
      server.reset();
      const empty = await request(server.app).get('/export/step');
      expect(empty.status).toBe(500);
      expect(empty.body.error).toMatch(/^export_step: /);
    } finally {
      kernel.dispose();
    }
  }, 120_000);
});

interface ToolResult {
  readonly isError: boolean;
  readonly summary: string;
  readonly data?: Record<string, unknown>;
  readonly error?: { readonly remediation?: string };
}

/** One exchange tool call over `POST /exchange`, as the CLI sends it with --app / --server. */
async function callTool(app: Express, name: string, params: Record<string, unknown>): Promise<ToolResult> {
  return (await request(app).post('/exchange').send({ name, params, client: 'cli' })).body as ToolResult;
}

function textOf(result: ToolResult): string {
  return [result.summary, result.error?.remediation ?? ''].join('\n');
}

describe('exchange tools without the exact kernel or Python', () => {
  it('export_step and import_step name the missing exact kernel (isError), never Python', async () => {
    const server = await loadServer({ LLULL_PYTHON: 'off' });
    server.applyCommand('add_box', { size: [10, 10, 10] });
    const exported = await callTool(server.app, 'export_step', {});
    expect(exported.isError).toBe(true);
    expect(textOf(exported)).not.toMatch(/Python/);
    const imported = await callTool(server.app, 'import_step', { stepBase64: Buffer.from('ISO-10303-21;').toString('base64') });
    expect(imported.isError).toBe(true);
    expect(textOf(imported)).toMatch(/KRN_NO_EXACT_KERNEL/);
    expect(Object.keys(server.getLiveDoc().entities)).toHaveLength(1);
  });

  it('import_code explains how to enable the bridge when LLULL_PYTHON=off', async () => {
    const server = await loadServer({ LLULL_PYTHON: 'off', LLULL_ALLOW_CODE_EXECUTION: '1' });
    const result = await callTool(server.app, 'import_code', { code: 'result = 1' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/LLULL_PYTHON/);
  });

  it('import_code is refused by default, and the document is untouched', async () => {
    const server = await loadServer({ LLULL_PYTHON: CADQUERY_PYTHON });
    server.applyCommand('add_box', { size: [10, 10, 10] });
    const result = await callTool(server.app, 'import_code', { code: 'result = 1' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/LLULL_ALLOW_CODE_EXECUTION=1/);
    expect(Object.keys(server.getLiveDoc().entities)).toHaveLength(1);
  });

  it('import_step with no input reports a clear error', async () => {
    const server = await loadServer({ LLULL_PYTHON: 'off' });
    const result = await callTool(server.app, 'import_step', {});
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/stepBase64 or path/);
  });

  it('the CLI catalog serves the exchange tools', () => {
    const names = exchangeToolDefinitions().map((tool) => tool.name);
    for (const tool of ['export_step', 'import_step', 'import_code']) expect(names).toContain(tool);
  });
});

describe.skipIf(requireTool('native:llull-kernel', hasKernel))('STEP exchange tools on the exact kernel (no Python)', () => {
  let server: LoadedServer;
  let kernel: { dispose: () => void };

  beforeAll(async () => {
    server = await loadServer({ LLULL_PYTHON: 'off' });
    kernel = await withNativeKernel();
  }, 60_000);

  afterAll(() => kernel.dispose());

  it('export_step returns stepBase64 in the data and never in the summary', async () => {
    server.reset();
    seedPlateWithHole(server);
    const result = await callTool(server.app, 'export_step', { name: 'plate' });
    expect(result.isError).toBeFalsy();
    const stepBase64 = result.data?.['stepBase64'];
    expect(typeof stepBase64).toBe('string');
    expect(Buffer.from(stepBase64 as string, 'base64').toString('utf8')).toContain('ISO-10303-21');
    expect(textOf(result)).not.toContain(stepBase64 as string);
    expect(textOf(result)).toMatch(/plate\.step/);
    expect(result.data?.['fileName']).toBe('plate.step');
  }, 120_000);

  it('import_step adds the STEP solids (named, coloured meshes) to the live document', async () => {
    server.reset();
    seedPlateWithHole(server);
    const exported = await callTool(server.app, 'export_step', {});
    const stepBase64 = exported.data?.['stepBase64'] as string;
    server.reset();
    const imported = await callTool(server.app, 'import_step', { stepBase64 });
    expect(imported.isError).toBeFalsy();
    const entities = Object.values(server.getLiveDoc().entities) as Array<{ kind: string; name?: string; color?: string }>;
    expect(entities).toHaveLength(1);
    expect(entities[0]?.kind).toBe('mesh');
    expect(entities[0]?.name).toBe('Base plate');
    expect(entities[0]?.color).toBe('#336699');
  }, 120_000);
});

describe.skipIf(requireTool('python', hasCadQuery))('import_code with CadQuery', () => {
  let server: LoadedServer;

  beforeAll(async () => {
    server = await loadServer({ LLULL_PYTHON: CADQUERY_PYTHON, LLULL_ALLOW_CODE_EXECUTION: '1' });
  }, 60_000);

  it('import_code replaces the live document from exported parametric code', async () => {
    server.reset();
    seedPlateWithHole(server);
    server.applyCommand('set_parameter', { name: 'width', expression: '40' });
    const code = server.applyCommand('export_code', { language: 'cadquery' }).data?.text ?? '';
    expect(code).toContain('LLULL_TRACE');

    server.reset();
    server.applyCommand('add_sphere', { radius: 3 });
    const before = Object.keys(server.getLiveDoc().entities);
    const result = await callTool(server.app, 'import_code', { code });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toMatch(/parametric/);
    const after = server.getLiveDoc();
    const kinds = Object.values(after.entities).map((e) => e.kind);
    expect(Object.keys(after.entities)).not.toEqual(before);
    expect(kinds).not.toContain('sphere');
    expect(Object.values(after.entities).map((e) => e.name)).toContain('Base plate');
  }, 120_000);

  it('import_code with a raw script appends meshes and reports success', async () => {
    server.reset();
    const result = await callTool(server.app, 'import_code', {
      code: 'import cadquery as cq\nresult = cq.Workplane().box(10,20,30)\n',
      mode: 'append',
    });
    expect(result.isError).toBeFalsy();
    expect(textOf(result)).toMatch(/non-llull/);
    expect(Object.values(server.getLiveDoc().entities).map((e) => e.kind)).toEqual(['mesh']);
  }, 120_000);

  it('import_code surfaces script errors and leaves the document unchanged', async () => {
    server.reset();
    server.applyCommand('add_sphere', { radius: 3 });
    const result = await callTool(server.app, 'import_code', { code: 'raise RuntimeError("kaboom 7")\n' });
    expect(result.isError).toBe(true);
    expect(textOf(result)).toMatch(/kaboom 7/);
    expect(Object.values(server.getLiveDoc().entities).map((e) => e.kind)).toEqual(['sphere']);
  }, 120_000);
});

describe('exchange tools with an exchange directory', () => {
  let server: LoadedServer;
  let exchangeDir: string;

  beforeAll(async () => {
    exchangeDir = await mkdtemp(path.join(tmpdir(), 'llull-xchg-'));
    server = await loadServer({ LLULL_PYTHON: CADQUERY_PYTHON, LLULL_ALLOW_CODE_EXECUTION: '1', LLULL_EXCHANGE_DIR: exchangeDir });
  }, 60_000);

  afterAll(async () => {
    await rm(exchangeDir, { recursive: true, force: true });
  });

  it.skipIf(requireTool('native:llull-kernel', hasKernel))(
    'export_step saves into the directory, import_step reads it back by path',
    async () => {
      server.reset();
      const kernel = await withNativeKernel();
      try {
        seedPlateWithHole(server);
        const exported = await callTool(server.app, 'export_step', { name: 'saved' });
        expect(exported.isError).toBeFalsy();
        expect(exported.data?.['savedTo']).toBe(path.join(exchangeDir, 'saved.step'));
        expect((await readFile(path.join(exchangeDir, 'saved.step'), 'utf8')).startsWith('ISO-10303-21')).toBe(true);
        server.reset();
        const imported = await callTool(server.app, 'import_step', { path: 'saved.step' });
        expect(imported.isError).toBeFalsy();
        expect(Object.values(server.getLiveDoc().entities).map((e) => e.name)).toEqual(['Base plate']);
      } finally {
        kernel.dispose();
        const { setGeometryKernel } = await import('@core/geometry/kernel');
        setGeometryKernel(null);
      }
    },
    120_000,
  );

  it.skipIf(requireTool('python', hasCadQuery))(
    'import_code reads a script by path',
    async () => {
      server.reset();
      await writeFile(path.join(exchangeDir, 'raw.py'), 'import cadquery as cq\nresult = cq.Workplane().box(5,5,5)\n');
      const result = await callTool(server.app, 'import_code', { path: 'raw.py' });
      expect(result.isError).toBeFalsy();
      expect(Object.keys(server.getLiveDoc().entities)).toHaveLength(1);
    },
    120_000,
  );

  it('rejects path traversal and absolute paths', async () => {
    server.reset();
    for (const bad of ['../etc/passwd', '/etc/passwd']) {
      const step = await callTool(server.app, 'import_step', { path: bad });
      expect(step.isError).toBe(true);
      expect(textOf(step)).toMatch(/inside the exchange directory/);
      const code = await callTool(server.app, 'import_code', { path: bad });
      expect(code.isError).toBe(true);
      expect(textOf(code)).toMatch(/inside the exchange directory/);
    }
    expect(Object.keys(server.getLiveDoc().entities)).toHaveLength(0);
  });
});
