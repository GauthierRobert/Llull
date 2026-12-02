/** POST /vault/check-in: the desktop's File > Vault > Check In runs in the backend (its plm commands need the plugins), on the live document. */

import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { _resetLiveDoc } from '../src/liveDocument';
import { currentHolder } from '../src/plm/vault/vault';
import { buildVaultRouter } from '../src/plm/vault/vaultRoutes';

const app = express();
app.use(express.json());
app.use(buildVaultRouter((_req, _res, next) => next()));
const dir = path.join(mkdtempSync(path.join(tmpdir(), 'llull-vault-route-')), 'vault');
const alice = currentHolder({ LLULL_USER: 'alice' }, 'desk-A');
const bob = currentHolder({ LLULL_USER: 'bob' }, 'desk-B');

afterAll(() => _resetLiveDoc());

describe('POST /vault/check-in', () => {
  it('checks the live managed item in (checkpoint_iteration ran) and answers the document to load; a second holder is refused', async () => {
    _resetLiveDoc(
      execute(createEmptyDocument(), 'set_item_identity', {
        partNumber: 'LL-3001',
        name: 'Bracket',
        itemType: 'part',
        at: '2026-11-02T09:00:00Z',
        by: 'u-1',
      }).document,
    );
    const done = await request(app).post('/vault/check-in').send({ dir, holder: alice });
    expect(done.status).toBe(200);
    expect(done.body.message).toMatch(/^LL-3001 rev A iteration \d+ checked in/);
    const checkedIn = deserializeDocument(done.body.json as string);
    expect(checkedIn.plm?.item.revisions['A']?.iterations.length).toBeGreaterThanOrEqual(1);

    const other = await request(app).post('/vault/check-in').send({ dir, holder: bob });
    expect(other.body).toEqual({ message: expect.stringMatching(/^PLM_VAULT_NOT_HELD|^PLM_VAULT_LOCKED/) });
  });

  it('refuses an unmanaged document with a message only, and a malformed body with 400', async () => {
    _resetLiveDoc(createEmptyDocument());
    expect((await request(app).post('/vault/check-in').send({ dir, holder: alice })).body).toEqual({
      message: 'Only a managed item can be checked in (set_item_identity makes the document one).',
    });
    expect((await request(app).post('/vault/check-in').send({ dir })).status).toBe(400);
    expect((await request(app).post('/vault/check-in').send({ dir: '', holder: alice })).status).toBe(400);
  });
});
