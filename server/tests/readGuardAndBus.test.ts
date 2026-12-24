/**
 * guardRead (token / loopback / proxy), SSE backpressure + subscriber cap, idempotency cache rules,
 * unreadable-autosave quarantine.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import request from 'supertest';
import { app } from '../src/index';
import { _resetLiveDoc, subscribeLive, liveSubscriberCount, MAX_LIVE_SUBSCRIBERS } from '../src/live/liveDocument';
import { _resetHistory, applyCommand, canUndo, undo } from '../src/live/commandBus';
import type { Response } from 'express';

const TOKEN = 'secret-token';
const ENV_KEYS = ['LLULL_AUTH_TOKEN', 'LLULL_REQUIRE_TOKEN_FOR_REST', 'LLULL_ALLOWED_ORIGINS'];

beforeEach(() => {
  _resetLiveDoc();
  _resetHistory();
});
afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe('guardRead', () => {
  it('is open without a token', async () => {
    expect((await request(app).get('/live/snapshot')).status).toBe(200);
    expect((await request(app).get('/export/step')).status).not.toBe(401); // 503 / 500 without a STEP backend: the guard let it through
  });

  it('with a token: rejects bare loopback requests and ?access_token=, accepts bearer', async () => {
    process.env['LLULL_AUTH_TOKEN'] = TOKEN;
    expect((await request(app).get('/live/snapshot')).status).toBe(401);
    expect((await request(app).get('/export/step')).status).toBe(401);
    expect((await request(app).get('/live')).status).toBe(401);
    const bearer = await request(app).get('/live/snapshot').set('Authorization', `Bearer ${TOKEN}`);
    expect(bearer.status).toBe(200);
    const query = await request(app).get('/live/snapshot').query({ access_token: TOKEN });
    expect(query.status).toBe(401);
  });

  it('with a token: the local UI (allowed Origin, loopback) still reads', async () => {
    process.env['LLULL_ALLOWED_ORIGINS'] = 'http://localhost:5173';
    process.env['LLULL_AUTH_TOKEN'] = TOKEN;
    const res = await request(app).get('/live/snapshot').set('Origin', 'http://localhost:5173');
    expect(res.status).toBe(200);
    const foreign = await request(app).get('/live/snapshot').set('Origin', 'https://evil.example');
    expect(foreign.status).toBe(403);
  });

  it('with a token: a proxied request (X-Forwarded-For / Forwarded) is not trusted as loopback', async () => {
    process.env['LLULL_ALLOWED_ORIGINS'] = 'http://localhost:5173';
    process.env['LLULL_AUTH_TOKEN'] = TOKEN;
    const origin = 'http://localhost:5173';
    const xff = await request(app).get('/live/snapshot').set('Origin', origin).set('X-Forwarded-For', '203.0.113.9');
    expect(xff.status).toBe(401);
    const fwd = await request(app).post('/command').set('Origin', origin).set('Forwarded', 'for=203.0.113.9').send({ name: 'add_box' });
    expect(fwd.status).toBe(401);
  });
});

describe('SSE backpressure and cap', () => {
  const fakeResponse = (writableLength: number): Response => ({ write: vi.fn(), destroy: vi.fn(), writableLength }) as unknown as Response;

  it('drops and destroys a subscriber whose backlog exceeds 8 MB', () => {
    const slow = fakeResponse(9 * 1024 * 1024);
    const before = liveSubscriberCount();
    subscribeLive(slow);
    expect(slow.destroy).toHaveBeenCalled();
    expect(liveSubscriberCount()).toBe(before);
  });

  it('ends a stream whose opening snapshot cannot be written (no silent, unsubscribed stream)', () => {
    const dead = {
      write: vi.fn(() => {
        throw new Error('socket gone');
      }),
      end: vi.fn(),
      destroy: vi.fn(),
      writableLength: 0,
    } as unknown as Response;
    const before = liveSubscriberCount();
    subscribeLive(dead)();
    expect(dead.end).toHaveBeenCalled();
    expect(liveSubscriberCount()).toBe(before);
  });

  it('GET /live answers 503 at the subscriber cap', async () => {
    const unsubscribers = Array.from({ length: MAX_LIVE_SUBSCRIBERS }, () => subscribeLive(fakeResponse(0)));
    const res = await request(app).get('/live');
    expect(res.status).toBe(503);
    for (const unsubscribe of unsubscribers) unsubscribe();
  });
});

describe('idempotency cache', () => {
  it('does not cache read-only results (a later call sees fresh state)', () => {
    const first = applyCommand('export_stl', {}, 'q1');
    applyCommand('add_box', { size: [1, 1, 1] });
    const second = applyCommand('export_stl', {}, 'q1');
    expect(second).not.toBe(first);
    expect(second.summary).not.toBe(first.summary);
  });

  it('rejects a reused commandId with different params', () => {
    const first = applyCommand('add_box', { size: [1, 1, 1] }, 'dup');
    const second = applyCommand('add_box', { size: [2, 2, 2] }, 'dup');
    expect(first.isError).toBe(false);
    expect(second.isError).toBe(true);
    expect(second.summary).toMatch(/already used/);
  });

  it('recomputes canUndo/canRedo when serving a cached result', () => {
    const first = applyCommand('add_box', { size: [1, 1, 1] }, 'c1');
    expect(first.canUndo).toBe(true);
    undo();
    const replay = applyCommand('add_box', { size: [1, 1, 1] }, 'c1');
    expect(canUndo()).toBe(false);
    expect(replay.canUndo).toBe(false);
    expect(replay.summary).toBe(first.summary);
  });
});

describe('unreadable recovery slot', () => {
  it('is renamed aside on a supervised restart before starting empty', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'llull-recovery-'));
    const file = path.join(dir, 'untitled-ab12.json');
    fs.writeFileSync(file, '{ not json');
    fs.writeFileSync(
      path.join(dir, 'untitled-ab12.meta.json'),
      JSON.stringify({
        id: 'untitled-ab12',
        path: null,
        kind: 'document',
        label: 'Untitled document',
        changedAt: '2026-01-01T00:00:00.000Z',
        changeCount: 1,
      }),
    );
    fs.writeFileSync(path.join(dir, 'active.json'), JSON.stringify({ id: 'untitled-ab12', path: null }));
    vi.resetModules();
    vi.stubEnv('LLULL_RECOVERY_DIR', dir);
    vi.stubEnv('LLULL_RECOVERY_RESUME', '1');
    vi.stubEnv('VITEST', '');
    vi.stubEnv('TEST', '');
    vi.stubEnv('LLULL_AUTOSAVE_DISABLED', '');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const live = await import('../src/live/liveDocument');
      expect(live.getLiveDoc().order).toEqual([]);
      const names = fs.readdirSync(dir);
      expect(names.some((name) => name.startsWith('untitled-ab12.json.unreadable-'))).toBe(true);
      expect(fs.existsSync(file)).toBe(false);
      expect(String(warn.mock.calls[0]?.[0])).toContain('moved aside');
    } finally {
      warn.mockRestore();
      vi.unstubAllEnvs();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
