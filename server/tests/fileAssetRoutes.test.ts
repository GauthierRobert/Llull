/**
 * POST /assets/file (RV-M78-FU): a raw file lands in the mesh asset store under its sha256 and a command reads it back by `fileKey`;
 * empty body 400, over the 32 MiB cap 413, no token refused.
 */

import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';

const CACHE = mkdtempSync(path.join(tmpdir(), 'llull-file-asset-'));
process.env['LLULL_MESH_CACHE'] = CACHE;

import { app } from '../src/index';
import { defaultMeshAssetStore } from '../src/meshAssets/store';

const TOKEN = 'file-asset-test-token';
const auth = ['Authorization', `Bearer ${TOKEN}`] as const;
const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

beforeEach(() => {
  process.env['LLULL_AUTH_TOKEN'] = TOKEN;
});
afterEach(() => {
  delete process.env['LLULL_AUTH_TOKEN'];
});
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
});
