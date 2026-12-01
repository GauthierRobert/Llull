/**
 * Exchange tools over REST and the CLI: `unshapeExchangeResult`, `POST /exchange`, and the CLI (local
 * in-process + `file=`). STEP runs on the exact kernel (a scripted one here, LC2); a real STEP round trip
 * (export_step → import_step) runs on the native kernel when it is built.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import request from 'supertest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { shapeToolCallContent } from '@protocol/index';
import { getGeometryKernel, setGeometryKernel } from '@core/geometry/kernel';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { unshapeExchangeResult } from '../src/exchangeResult';
import { buildExchangeRouter } from '../src/exchangeRoutes';
import { exchangeOptionsWithDwg } from '../src/dwgConvert';
import type { ExchangeOptions } from '../src/pythonExchange';
import { EXIT_COMMAND_ERROR, EXIT_OK, EXIT_USAGE, runCli, type CliIo } from '../src/cli/main';
import { withFileContent } from '../src/cli/exchange';
import { getLiveDoc } from '../src/liveDocument';
import { FAKE_STEP_TEXT, fakeStepKernel } from './exchangeTestSupport';
import { createNativeTestKernel, describeNative } from './kernelTestSupport';

const fakeOptions: ExchangeOptions = { port: null, files: null, dwg: null, allowCodeExecution: false };

const installed = getGeometryKernel();
beforeAll(() => setGeometryKernel(fakeStepKernel()));
afterAll(() => setGeometryKernel(installed));

function capture(exchangeOptions: () => ExchangeOptions = () => fakeOptions): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      readStdin: () => Promise.resolve(''),
      env: {},
      prepareKernel: () => Promise.resolve(),
      exchangeOptions,
    },
  };
}

const work = (): string => mkdtempSync(path.join(tmpdir(), 'llull-exchange-'));

describe('unshapeExchangeResult', () => {
  it('recovers summary, affected ids and data from a shaped tool result', () => {
    const shaped = shapeToolCallContent({ summary: 'done', affected: ['a', 'b'], isError: false, data: { n: 1 } });
    expect(unshapeExchangeResult(shaped)).toEqual({ summary: 'done', affected: ['a', 'b'], isError: false, data: { n: 1 } });
  });

  it('reads affected ids from the text when there is no data, and unwraps non-record data', () => {
    expect(unshapeExchangeResult(shapeToolCallContent({ summary: 's', affected: ['x'], isError: false }))).toEqual({
      summary: 's',
      affected: ['x'],
      isError: false,
    });
    expect(unshapeExchangeResult(shapeToolCallContent({ summary: 's', affected: [], isError: true, data: [1] }))).toEqual({
      summary: 's',
      affected: [],
      isError: true,
      data: [1],
    });
  });
});

describe('POST /exchange', () => {
  const app = express();
  app.use(express.json());
  app.use(buildExchangeRouter((_req, _res, next) => next(), fakeOptions));

  it('runs import_step through the command bus and reports the change', async () => {
    const response = await request(app)
      .post('/exchange')
      .send({ name: 'import_step', params: { stepBase64: Buffer.from('ISO-10303-21;').toString('base64') } });
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ isError: false, changed: true });
    const ids = (response.body as { affected: string[] }).affected;
    expect(ids).toHaveLength(1);
    expect(getLiveDoc().entities[ids[0] ?? '']?.name).toBe('plate');
  });

  it('answers 400 without a name, 404 for a non-exchange tool, isError for a failing port', async () => {
    expect((await request(app).post('/exchange').send({})).status).toBe(400);
    expect((await request(app).post('/exchange').send({ name: 'add_box' })).status).toBe(404);
    const bad = await request(app)
      .post('/exchange')
      .send({ name: 'import_step', params: { stepBase64: Buffer.from('nope').toString('base64') } });
    expect(bad.body).toMatchObject({ isError: true, changed: false });
    expect((bad.body as { summary: string }).summary).toMatch(/not a STEP file/);
  });
});

describe('llull CLI — exchange tools', () => {
  it('imports a STEP file into a local document with file=', async () => {
    const dir = work();
    const doc = path.join(dir, 'a.llull');
    const step = path.join(dir, 'part.step');
    writeFileSync(step, FAKE_STEP_TEXT);
    const c = capture();
    expect(await runCli(['import_step', `file=${step}`, '--doc', doc], c.io)).toBe(EXIT_OK);
    expect(c.out[0]).toMatch(/Imported 1 mesh bod/);
    const saved = deserializeDocument(readFileSync(doc, 'utf8'));
    expect(Object.values(saved.entities).map((entity) => entity.name)).toEqual(['plate']);
  });

  it('saves export_step output with --save and lists/describes the exchange tools', async () => {
    const dir = work();
    const doc = path.join(dir, 'a.llull');
    await runCli(['add_box', 'size=[1,1,1]', '--doc', doc], capture().io);
    const c = capture();
    expect(await runCli(['export_step', '--save', path.join(dir, 'p.step'), '--doc', doc], c.io)).toBe(EXIT_OK);
    expect(readFileSync(path.join(dir, 'p.step'), 'utf8')).toBe(FAKE_STEP_TEXT);

    const list = capture();
    await runCli(['list', 'exchange'], list.io);
    expect(list.out[0]).toMatch(/^import_step \[exchange\]/m);
    const described = capture();
    await runCli(['describe', 'import_dwg'], described.io);
    expect(described.out[0]).toMatch(/- dwgBase64 \(string\)/);
  });

  it('reports a missing Python bridge (import_code only), a bad file= and file= on a tool without content', async () => {
    const noPython = capture(() => ({ port: null, dwg: null, allowCodeExecution: true }));
    expect(await runCli(['import_code', 'code=x=1', '--doc', path.join(work(), 'x.llull')], noPython.io)).toBe(EXIT_COMMAND_ERROR);
    expect(noPython.out[0]).toMatch(/Python/);

    const missing = capture();
    expect(await runCli(['import_step', 'file=/nope/x.step', '--doc', path.join(work(), 'x.llull')], missing.io)).toBe(EXIT_USAGE);
    expect(() => withFileContent('export_step', { file: 'x' })).toThrow(/takes no file=/);
    expect(withFileContent('import_code', { mode: 'append' })).toEqual({ mode: 'append' });
  });

  it('treats path= of link_document / refresh_link as the file to import only when fileKey and text are both absent', () => {
    const fileKey = 'a'.repeat(64);
    for (const tool of ['link_document', 'refresh_link']) {
      expect(withFileContent(tool, { path: '/nope/plant.llull', text: '{}' })).toEqual({ path: '/nope/plant.llull', text: '{}' });
      expect(withFileContent(tool, { path: '/nope/plant.llull', fileKey })).toEqual({ path: '/nope/plant.llull', fileKey });
      expect(() => withFileContent(tool, { path: '/nope/plant.llull' })).toThrow(/ENOENT/);
    }
    expect(() => withFileContent('import_font', { path: '/nope/f.ttf' })).toThrow(/ENOENT/);
  });

  it('builds the default exchange options from the environment', () => {
    expect(exchangeOptionsWithDwg({ LLULL_PYTHON: 'off' }).port).toBeNull();
  });
});

describeNative('llull CLI — native STEP round trip', () => {
  let fake: ReturnType<typeof getGeometryKernel>;
  let native: ReturnType<typeof createNativeTestKernel>;
  beforeAll(() => {
    fake = getGeometryKernel();
    native = createNativeTestKernel();
    setGeometryKernel(native);
  });
  afterAll(() => {
    setGeometryKernel(fake);
    native.dispose();
  });

  it('exports STEP with the exact kernel and imports it back as one named mesh', async () => {
    const dir = work();
    const a = path.join(dir, 'a.llull');
    await runCli(['add_box', 'size=[40,30,10]', '--doc', a], capture().io);
    await runCli(['set_entity_name', 'id=box-1.1', 'name=plate', '--doc', a], capture().io);
    const exported = capture();
    expect(await runCli(['export_step', '--save', path.join(dir, 'part.step'), '--doc', a], exported.io)).toBe(EXIT_OK);
    expect(readFileSync(path.join(dir, 'part.step'), 'utf8')).toMatch(/^ISO-10303-21;/);
    const imported = capture();
    const b = path.join(dir, 'b.llull');
    expect(await runCli(['import_step', `file=${path.join(dir, 'part.step')}`, '--doc', b], imported.io)).toBe(EXIT_OK);
    expect(imported.out[0]).toMatch(/Imported 1 mesh bod/);
    expect(Object.values(deserializeDocument(readFileSync(b, 'utf8')).entities).map((entity) => entity.name)).toEqual(['plate']);
  }, 120_000);
});
