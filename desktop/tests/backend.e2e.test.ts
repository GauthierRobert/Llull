/**
 * The desktop app minus Electron: the real server bundle started the way the app starts it
 * (backendEnv + startBackend, `child_process.fork` instead of `utilityProcess.fork`), then the
 * File menu operations (DocumentSession) and the Claude Code path (`llull --app` via the
 * discovery file) against it.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile, fork } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { encodePng } from '@lib/png';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { writeDesktopDiscovery } from '@server/cli/desktopDiscovery';
import { nativeBinaryPath, nativeInstallHint } from '@server/native/nativeBinary';
import { requestJson } from '@server/client/restClient';
import { chooseBackendPort, startBackend, type RunningBackend } from '../src/backend';
import { backendEnv, backendOrigin, desktopExportDir, nativeBundleDir } from '../src/backendEnv';
import { createDocumentSession, type DocumentSession } from '../src/documents';
import { export3mfToFile } from '../src/exportFile';
import { desktopLayout } from '../src/layout';
import { requireTool } from '../../tests/requireTool';

const repoRoot = path.resolve(__dirname, '..', '..');
const work = mkdtempSync(path.join(tmpdir(), 'llull-desktop-e2e-'));
const home = path.join(work, 'home');
const token = 'test-token-0123456789';
const layout = {
  ...desktopLayout({ packaged: false, resourcesPath: '', repoRoot, platform: process.platform }),
  webDir: path.join(work, 'web'),
  python: process.env['LLULL_TEST_PYTHON'] ?? 'off',
};

let backend: RunningBackend;
let session: DocumentSession;

/** The installed `llull` command, as Claude Code runs it (local --doc runs use the same Python). */
const runCli = (...args: string[]): Promise<{ stdout: string }> =>
  promisify(execFile)(process.execPath, [layout.cliEntry, ...args], {
    env: { ...process.env, LLULL_HOME: home, LLULL_PYTHON: layout.python },
  });

const nativeKernelBinary = nativeBinaryPath('llull-kernel', { ...process.env, LLULL_NATIVE_DIR: '' });
if (nativeKernelBinary === null && process.env['LLULL_REQUIRE_NATIVE_KERNEL'] === '1') throw new Error(nativeInstallHint('llull-kernel'));

beforeAll(async () => {
  mkdirSync(layout.webDir, { recursive: true });
  writeFileSync(path.join(layout.webDir, 'index.html'), '<!doctype html><title>llull</title>');
  const userData = path.join(work, 'userData');
  const port = await chooseBackendPort(userData);
  const url = backendOrigin(port);
  backend = await startBackend(
    (entry, env) => fork(entry, [], { env, stdio: 'ignore' }),
    layout.serverEntry,
    // Vitest sets TEST/VITEST, which keep the server from listening; the app never has them. The kernel override (set after
    // backendEnv, which drops inherited LLULL_* variables) points at a missing file, so this backend has no native kernel even where
    // solver/target/release holds a built llull-kernel (the repo fallback of nativeBinaryPath).
    {
      ...backendEnv({ port, token, layout, userDataDir: userData, baseEnv: { ...process.env, TEST: undefined, VITEST: undefined } }),
      LLULL_KERNEL_BIN: path.join(work, 'no-native', 'llull-kernel'),
    },
    url,
  );
  session = createDocumentSession({ url, token });
  writeDesktopDiscovery(home, { url, token, pid: process.pid, documentPath: null, version: 'test' });
}, 60_000);

afterAll(async () => {
  await backend.stop();
});

describe('desktop backend', () => {
  it('serves the web app on its origin and refuses REST calls without the launch token', async () => {
    const page = await fetch(`${backend.url}/`);
    expect(await page.text()).toContain('<title>llull</title>');
    const anonymous = await fetch(`${backend.url}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'add_box', params: { size: [1, 1, 1] } }),
    });
    expect(anonymous.status).toBe(401);
    const otherSite = await fetch(`${backend.url}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: '{}',
    });
    expect([401, 403]).toContain(otherSite.status);
  });

  it('without a native bundle falls through to Manifold and says why (kernel_info, TR-KRN-01)', async () => {
    const info = await runCli('kernel_info', '--app', '--json');
    expect(JSON.parse(info.stdout)).toMatchObject({
      ok: true,
      data: { active: 'manifold', fallbackReason: expect.stringMatching(/^NATIVE_TOOL_MISSING/) },
    });
  }, 120_000);

  it('drives the open document from the CLI with --app, then saves it like File > Save', async () => {
    const status = await runCli('status');
    expect(status.stdout).toMatch(/Desktop app: running at http:\/\/127\.0\.0\.1:\d+/);

    await session.newDocument();
    expect(await session.hasUnsavedChanges()).toBe(false);

    const added = await runCli('add_box', 'size=[10,20,30]', '--app', '--json');
    const boxId = (JSON.parse(added.stdout) as { affected: string[] }).affected[0] ?? '';
    await runCli('set_entity_name', `id=${boxId}`, 'name=bracket', '--app');
    expect(await session.hasUnsavedChanges()).toBe(true);

    const saved = await session.save(path.join(work, 'out', 'part.llull'));
    expect(await session.hasUnsavedChanges()).toBe(false);
    const doc = deserializeDocument(readFileSync(saved, 'utf8'));
    expect(Object.values(doc.entities).map((entity) => entity.name)).toEqual(['bracket']);

    const local = await runCli('describe_scene', '--doc', saved, '--json');
    expect(JSON.parse(local.stdout)).toMatchObject({ ok: true, data: { entityCount: 1 } });
  });

  it('opens a file into the live document and starts clean', async () => {
    const file = path.join(work, 'two.llull');
    await runCli('add_sphere', 'radius=2', '--doc', file);
    await runCli('add_cone', 'radius=1', 'height=2', '--doc', file);
    await session.open(file);
    expect(session.currentPath()).toBe(file);
    expect(await session.hasUnsavedChanges()).toBe(false);
    const scene = await runCli('describe_scene', '--app', '--json');
    expect(JSON.parse(scene.stdout)).toMatchObject({ data: { entityCount: 2 } });

    await runCli('undo', '--app');
    expect(await session.hasUnsavedChanges()).toBe(true);
  });

  it('capture_viewport --app: the renderer (here a fake client on the real /viewport/stream) answers, the CLI saves the PNG (VC-ASC-22)', async () => {
    const png = Buffer.from(encodePng(320, 200, new Uint8Array(320 * 200 * 4)));
    const headers = { Authorization: `Bearer ${token}` };
    const ticket = (await (await fetch(`${backend.url}/live/ticket`, { method: 'POST', headers })).json()) as { ticket: string };
    const stream = new AbortController();
    const response = await fetch(`${backend.url}/viewport/stream?ticket=${encodeURIComponent(ticket.ticket)}`, { signal: stream.signal });
    expect(response.status).toBe(200);
    const seen: { request: { width: number; height: number; view: string } }[] = [];
    void (async () => {
      const decoder = new TextDecoder();
      let buffer = '';
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(chunk, { stream: true });
        for (let end = buffer.indexOf('\n\n'); end >= 0; end = buffer.indexOf('\n\n')) {
          const frame = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          const data = frame.split('\n').find((line) => line.startsWith('data: '));
          if (!frame.includes('event: capture') || data === undefined) continue;
          const event = JSON.parse(data.slice(6)) as { id: string; request: { width: number; height: number; view: string } };
          seen.push(event);
          await fetch(`${backend.url}/viewport/frame/${event.id}`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({ png: png.toString('base64'), width: event.request.width, height: event.request.height }),
          });
        }
      }
    })().catch(() => undefined);
    try {
      const target = path.join(work, 'capture', 'engine.png');
      const out = await runCli('capture_viewport', 'view=front', 'width=320', 'height=200', '--save', target, '--app', '--json');
      expect(JSON.parse(out.stdout)).toMatchObject({ data: { width: 320, height: 200, view: 'front' } });
      expect(readFileSync(target)).toEqual(png);
      expect(seen).toHaveLength(1);
      expect(seen[0]?.request).toMatchObject({ width: 320, height: 200, view: 'front' });
    } finally {
      stream.abort();
    }
    const unavailable = await runCli('capture_viewport', '--app', '--json').catch((error: { stdout?: string }) => error);
    expect(JSON.stringify(unavailable)).toContain('VIEWPORT_UNAVAILABLE');
  }, 120_000);

  it('rejects an unreadable file and Save without a path', async () => {
    const broken = path.join(work, 'broken.llull');
    writeFileSync(broken, '{"not":"a document"}');
    await expect(session.open(broken)).rejects.toThrow(/load_document|invalid|format/i);
    await session.newDocument();
    await expect(session.save()).rejects.toThrow(/Save As/);
  });
});

// The KI7 default: with the native bundle (here the local release build of llull-kernel standing in for resources/native) the app
// starts the backend on the native OCCT 7.9 kernel, exactly as src/main.ts computes it.

describe.skipIf(requireTool('native:llull-kernel', nativeKernelBinary !== null))('desktop backend with the native bundle (KI7)', () => {
  let native: RunningBackend | undefined;

  beforeAll(async () => {
    const userData = path.join(work, 'userData-native');
    const port = await chooseBackendPort(userData);
    const nativeDir = nativeBundleDir(path.dirname(nativeKernelBinary!), process.platform, existsSync);
    native = await startBackend(
      (entry, env) => fork(entry, [], { env, stdio: 'ignore' }),
      layout.serverEntry,
      backendEnv({
        port,
        token,
        layout,
        userDataDir: userData,
        baseEnv: { ...process.env, TEST: undefined, VITEST: undefined, LLULL_KERNEL: undefined },
        nativeDir,
      }),
      backendOrigin(port),
    );
  }, 60_000);

  afterAll(async () => {
    await native?.stop();
  });

  it('runs the native OCCT 7.9 kernel in its own process (kernel_info)', async () => {
    const reply = await requestJson(`${native!.url}/command`, { token, body: { name: 'kernel_info', params: {} } });
    expect(reply.body).toMatchObject({ data: { active: 'occt', occtVersion: '7.9.2', isolation: 'process' } });
  }, 120_000);

  it('exports and re-imports STEP on the native kernel, with no Python (LC2: export_step / import_step over POST /exchange)', async () => {
    const call = async (
      url: string,
      name: string,
      params: unknown,
    ): Promise<{ summary?: string; isError?: boolean; data?: Record<string, unknown> }> =>
      (await requestJson(`${native!.url}${url}`, { token, body: url === '/exchange' ? { name, params, client: 'cli' } : { name, params } }))
        .body as { summary?: string; isError?: boolean; data?: Record<string, unknown> };
    await call('/command', 'add_box', { size: [40, 30, 10] });
    const exported = await call('/exchange', 'export_step', { save: false });
    expect(exported.isError).toBeFalsy();
    const stepBase64 = exported.data?.['stepBase64'];
    expect(typeof stepBase64).toBe('string');
    const imported = await call('/exchange', 'import_step', { stepBase64 });
    expect(imported.isError).toBeFalsy();
    expect(imported.summary).toMatch(/Imported 1 mesh bod/);
  }, 120_000);
});

describe('File > Export 3MF', () => {
  const exportDir = desktopExportDir(process.env, path.join(work, 'userData'));
  const hostedFiles = (): string[] => (existsSync(exportDir) ? readdirSync(exportDir) : []);

  it('has the backend write the package to the chosen file (no bytes through the app), and refuses an empty document', async () => {
    const target = path.join(work, 'out', 'plate.3mf');
    await session.newDocument();
    const before = hostedFiles();
    await expect(export3mfToFile({ url: backend.url, token, target, exportDir })).rejects.toThrow(/export_3mf/);
    expect(existsSync(target)).toBe(false);
    expect(hostedFiles()).toEqual(before);
    const made = await requestJson(`${backend.url}/command`, { body: { name: 'add_box', params: { size: [10, 20, 5] } }, token });
    expect(made.status).toBe(200);
    const message = await export3mfToFile({ url: backend.url, token, target, exportDir });
    const bytes = readFileSync(target);
    expect(bytes.subarray(0, 2).toString('latin1')).toBe('PK');
    expect(statSync(target).size).toBe(bytes.length);
    expect(statSync(target).size).toBeGreaterThan(500);
    expect(message).toBe(`${path.resolve(target)} (${statSync(target).size} bytes)`);
    // the hosted package was moved, not copied: the export folder holds nothing new
    expect(hostedFiles()).toEqual(before);
    await expect(export3mfToFile({ url: backend.url, token: 'wrong', target, exportDir })).rejects.toThrow(/401|HTTP/);
  });

  it('writes in the folder the desktop chose even when LLULL_EXPORT_DIR was given at launch (the backend env carries it)', () => {
    const env = backendEnv({
      port: 1,
      token: 't',
      layout,
      userDataDir: path.join(work, 'userData'),
      baseEnv: { LLULL_EXPORT_DIR: exportDir },
    });
    expect(env['LLULL_EXPORT_DIR']).toBe(exportDir);
  });
});
