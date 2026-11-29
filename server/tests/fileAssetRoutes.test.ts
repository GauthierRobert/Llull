/**
 * POST /assets/file (RV-M78-FU): a raw file lands in the mesh asset store under its sha256 and a command reads it back by `fileKey`;
 * empty body 400, over the 32 MiB cap 413, no token refused; the files folder budget (LLULL_FILE_ASSET_BUDGET_BYTES) refuses with 507.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request, { type Response } from 'supertest';

const CACHE = mkdtempSync(path.join(tmpdir(), 'llull-file-asset-'));
process.env['LLULL_MESH_CACHE'] = CACHE;

import { app } from '../src/index';
import { defaultMeshAssetStore } from '../src/meshAssets/store';
import { DEFAULT_FILE_ASSET_BUDGET_BYTES, fileAssetBudget, putFileWithinBudget } from '../src/meshAssets/fileBudget';

const TOKEN = 'file-asset-test-token';
const auth = ['Authorization', `Bearer ${TOKEN}`] as const;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  process.env['LLULL_AUTH_TOKEN'] = TOKEN;
});
afterEach(() => {
  delete process.env['LLULL_AUTH_TOKEN'];
  delete process.env['LLULL_FILE_ASSET_BUDGET_BYTES'];
});

const post = async (bytes: Uint8Array): Promise<Response> =>
  request(app)
    .post('/assets/file')
    .set(...auth)
    .set('Content-Type', 'application/octet-stream')
    .send(Buffer.from(bytes));
const filesDir = (): string => path.join(CACHE, 'files');
afterAll(() => {
  rmSync(CACHE, { recursive: true, force: true });
});

describe('POST /assets/file', () => {
  it('stores the bytes under their sha256 and the store reads them back', async () => {
    const bytes = Buffer.from('time,temp\n2026-01-01T00:00:00Z,20\n');
    const res = await request(app)
      .post('/assets/file')
      .set(...auth)
      .set('Content-Type', 'application/octet-stream')
      .send(bytes);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ key: sha(bytes), bytes: bytes.length });
    expect(Buffer.from(defaultMeshAssetStore().readFile(sha(bytes)) as Uint8Array)).toEqual(bytes);
  });

  it('refuses an empty body with 400, a body over 32 MiB with 413 and a request without the token', async () => {
    const empty = await request(app)
      .post('/assets/file')
      .set(...auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(0));
    expect(empty.status).toBe(400);
    const huge = await request(app)
      .post('/assets/file')
      .set(...auth)
      .set('Content-Type', 'application/octet-stream')
      .send(Buffer.alloc(32 * 1024 * 1024 + 1));
    expect(huge.status).toBe(413);
    const anonymous = await request(app).post('/assets/file').set('Content-Type', 'application/octet-stream').send(Buffer.from('x'));
    expect([401, 403]).toContain(anonymous.status);
  });

  it('refuses a file that would outgrow the folder budget with 507 ASSET_BUDGET_EXCEEDED and stores nothing', async () => {
    const first = Buffer.from('budget,first\n1,2\n');
    expect((await post(first)).status).toBe(200);
    process.env['LLULL_FILE_ASSET_BUDGET_BYTES'] = String(first.length + 4);
    const second = Buffer.from('budget,second\n3,4\n');
    const refused = await post(second);
    expect(refused.status).toBe(507);
    expect(refused.body).toMatchObject({ code: 'ASSET_BUDGET_EXCEEDED', budgetBytes: first.length + 4 });
    expect(refused.body.usedBytes).toBeGreaterThanOrEqual(first.length);
    expect(refused.body.error).toContain('LLULL_FILE_ASSET_BUDGET_BYTES');
    expect(existsSync(path.join(filesDir(), sha(second)))).toBe(false);
    expect(readdirSync(filesDir()).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('accepts bytes already stored (same key) as a no-op success even over the budget', async () => {
    const bytes = Buffer.from('already,stored\n5,6\n');
    expect((await post(bytes)).status).toBe(200);
    process.env['LLULL_FILE_ASSET_BUDGET_BYTES'] = '1';
    const again = await post(bytes);
    expect(again.status).toBe(200);
    expect(again.body).toEqual({ key: sha(bytes), bytes: bytes.length });
  });
});

describe('putFileWithinBudget', () => {
  it('writes atomically (no temporaries left), reports stored / existing, and reserves concurrent uploads against the budget', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'llull-file-budget-'));
    try {
      const a = new Uint8Array(60).fill(1);
      const b = new Uint8Array(60).fill(2);
      const [one, two] = await Promise.all([putFileWithinBudget(dir, a, 100), putFileWithinBudget(dir, b, 100)]);
      expect([one?.kind, two?.kind].sort()).toEqual(['over-budget', 'stored']);
      expect(await putFileWithinBudget(dir, a, 1)).toMatchObject({ kind: one?.kind === 'stored' ? 'existing' : 'over-budget' });
      expect(readdirSync(path.join(dir, 'files')).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reads the budget from LLULL_FILE_ASSET_BUDGET_BYTES, 2 GiB when unset or invalid', () => {
    expect(fileAssetBudget({})).toBe(DEFAULT_FILE_ASSET_BUDGET_BYTES);
    expect(DEFAULT_FILE_ASSET_BUDGET_BYTES).toBe(2 * 1024 * 1024 * 1024);
    expect(fileAssetBudget({ LLULL_FILE_ASSET_BUDGET_BYTES: 'lots' })).toBe(DEFAULT_FILE_ASSET_BUDGET_BYTES);
    expect(fileAssetBudget({ LLULL_FILE_ASSET_BUDGET_BYTES: '1024' })).toBe(1024);
  });
});
