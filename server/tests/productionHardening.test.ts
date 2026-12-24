/** Production hardening: shared limiters, local-only surface, headers, probes, child cleanup, per-client caps. */
import { describe, it, expect, afterEach } from 'vitest';
import request from 'supertest';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'node:child_process';
import { app } from '../src/index';
import { BusyError, concurrencyLimiter, createPythonExchangePort } from '../src/exchange/pythonExchange';
import { killAllChildren, liveChildCount, trackChild } from '../src/process/childProcesses';
import { contentSecurityPolicy } from '../src/http/security';
import { liveSubscriberCount } from '../src/live/liveDocument';
import { convertDwgLimited } from '../src/exchange/dwgConvert';

const ENV_KEYS = ['LLULL_AUTH_TOKEN', 'LLULL_ALLOWED_ORIGINS', 'LLULL_LIVE_MAX_PER_CLIENT', 'LLULL_PYTHON_QUEUE_MAX'];
afterEach(() => {
  for (const key of ENV_KEYS) delete process.env[key];
});

describe('shared DWG limiter', () => {
  it('exposes one limited converter (the unlimited one is module-private)', async () => {
    await expect(convertDwgLimited(Buffer.from('not a dwg'))).rejects.toMatchObject({ status: 400 });
  });
});

describe('local-only surface (LC1)', () => {
  it('serves no multi-user licence or admin routes, and no MCP endpoint', async () => {
    for (const route of ['/license', '/admin/users', '/admin/audit', '/admin/license', '/mcp']) {
      expect((await request(app).get(route)).status).toBe(404);
    }
  });
});

describe('python queue cap', () => {
  it('rejects with BusyError past the queue cap', async () => {
    const limit = concurrencyLimiter(1, 1);
    let release: () => void = () => undefined;
    const running = limit(() => new Promise<void>((resolve) => (release = resolve)));
    const queued = limit(() => Promise.resolve('queued'));
    await expect(limit(() => Promise.resolve('x'))).rejects.toBeInstanceOf(BusyError);
    release();
    await running;
    await expect(queued).resolves.toBe('queued');
  });

  it('createPythonExchangePort honours LLULL_PYTHON_QUEUE_MAX (busy -> BusyError)', async () => {
    process.env['LLULL_PYTHON_QUEUE_MAX'] = '1';
    const script = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'llull-busy-')), 'slow.py');
    fs.writeFileSync(script, 'import time,sys\ntime.sleep(1.5)\nprint("{\\"ok\\": true, \\"trace\\": {}, \\"traced\\": true}")\n');
    const port = createPythonExchangePort({ python: 'python3', build123dPython: 'python3', timeoutMs: 10_000, bridgeScript: script });
    const calls = [1, 2, 3, 4].map(() =>
      port.runProgram({ language: 'cadquery', source: '' }).then(
        () => 'ok',
        (error: unknown) => error,
      ),
    );
    const results = await Promise.all(calls);
    expect(results.filter((r) => r instanceof BusyError).length).toBeGreaterThanOrEqual(1);
    killAllChildren();
  }, 20_000);
});

describe('CSRF on token-less reads', () => {
  it('refuses cross-site fetches and foreign origins, allows plain and allowlisted requests', async () => {
    process.env['LLULL_ALLOWED_ORIGINS'] = 'http://localhost:5173';
    expect((await request(app).get('/live/snapshot').set('Sec-Fetch-Site', 'cross-site')).status).toBe(403);
    expect((await request(app).get('/live/snapshot').set('Origin', 'https://evil.example')).status).toBe(403);
    expect((await request(app).get('/live/snapshot').set('Sec-Fetch-Site', 'same-origin')).status).toBe(200);
    expect(
      (await request(app).get('/live/snapshot').set('Origin', 'http://localhost:5173').set('Sec-Fetch-Site', 'cross-site')).status,
    ).toBe(200);
    expect((await request(app).get('/live/snapshot')).status).toBe(200);
  });
});

describe('security headers and probes', () => {
  it('sets baseline headers and hides x-powered-by', async () => {
    const res = await request(app).get('/health');
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('serves /health through the Host allowlist like every route; only a challenge probe skips the Host check', async () => {
    expect((await request(app).get('/health').set('Host', '10.1.2.3:3001')).status).toBe(403);
    expect((await request(app).get('/health').set('Host', 'localhost:3001')).status).toBe(200);
    expect((await request(app).get('/health').set('Host', '10.1.2.3:3001').query({ challenge: 'ab12' })).status).toBe(200);
    expect((await request(app).get('/live/snapshot').set('Host', '10.1.2.3:3001')).status).toBe(403);
  });

  it('CSP covers wasm, blob workers/images and forbids framing', () => {
    process.env['LLULL_ALLOWED_ORIGINS'] = 'http://localhost:5173';
    const csp = contentSecurityPolicy();
    for (const part of [
      "script-src 'self' 'wasm-unsafe-eval'",
      "worker-src 'self' blob:",
      "img-src 'self' data: blob:",
      "frame-ancestors 'none'",
      "object-src 'none'",
    ]) {
      expect(csp).toContain(part);
    }
    expect(csp).toMatch(/connect-src 'self' http:\/\/localhost:5173/);
  });
});

describe('child process registry', () => {
  it('killAllChildren SIGKILLs tracked children', async () => {
    const child = trackChild(spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' }));
    expect(liveChildCount()).toBe(1);
    const closed = new Promise<string | null>((resolve) => child.once('close', (_code, signal) => resolve(signal)));
    expect(killAllChildren()).toBe(1);
    expect(await closed).toBe('SIGKILL');
    expect(liveChildCount()).toBe(0);
  });
});

describe('per-client live stream cap', () => {
  it('answers 429 past LLULL_LIVE_MAX_PER_CLIENT', async () => {
    process.env['LLULL_LIVE_MAX_PER_CLIENT'] = '1';
    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const before = liveSubscriberCount();
    const controller = new AbortController();
    try {
      const first = await fetch(`http://127.0.0.1:${port}/live`, { signal: controller.signal });
      expect(first.status).toBe(200);
      const second = await fetch(`http://127.0.0.1:${port}/live`);
      expect(second.status).toBe(429);
      expect(liveSubscriberCount()).toBe(before + 1);
    } finally {
      controller.abort();
      server.closeAllConnections();
      server.close();
    }
  });

  it('a forwarded header does not escape the cap (loopback-only backend, no proxy: LC1)', async () => {
    process.env['LLULL_LIVE_MAX_PER_CLIENT'] = '1';
    const server = app.listen(0);
    const { port } = server.address() as { port: number };
    const controller = new AbortController();
    const proxied = { 'X-Forwarded-For': '203.0.113.7' };
    try {
      const first = await fetch(`http://127.0.0.1:${port}/live`, { headers: proxied, signal: controller.signal });
      const second = await fetch(`http://127.0.0.1:${port}/live`, { headers: proxied, signal: controller.signal });
      expect([first.status, second.status]).toEqual([200, 429]);
    } finally {
      delete process.env['LLULL_LIVE_MAX_PER_CLIENT'];
      controller.abort();
      server.closeAllConnections();
      server.close();
    }
  });
});
