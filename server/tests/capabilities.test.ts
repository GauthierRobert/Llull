/**
 * `GET /capabilities`: what the machine can run, asked before a run. Fake executables stand for the engines (POSIX scripts), so the suite does not
 * depend on which tools are installed.
 */

import { chmodSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Capabilities, EngineToolId } from '@protocol/index';
import { createCapabilityProbe, FAILED_PROBE_TTL_MS } from '../src/host/capabilities';
import { app } from '../src/index';

const dir = mkdtempSync(path.join(tmpdir(), 'llull-capabilities-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function script(name: string, body: string): string {
  const file = path.join(dir, name);
  writeFileSync(file, `#!/bin/sh\n${body}\n`);
  chmodSync(file, 0o755);
  return file;
}

const toolOf = (found: Capabilities, id: EngineToolId): Capabilities['tools'][number] | undefined =>
  found.tools.find((tool) => tool.id === id);

const fakes = (): NodeJS.ProcessEnv => ({
  PATH: process.env['PATH'],
  LLULL_MESH_BIN: script('mesh', 'echo "llull-mesh 0.1.0 (Netgen 6.2, OCCT 7.9.2)"'),
  LLULL_CCX: script('ccx', 'echo "This is Version 2.21"; exit 201'),
  LLULL_COMPUTE: script('compute', 'echo "llull-compute 0.1.0"'),
});

describe.skipIf(process.platform === 'win32')('capability probe', () => {
  let env: NodeJS.ProcessEnv;
  beforeEach(() => {
    env = fakes();
  });

  it('reports every engine that starts, with its version and no hint', async () => {
    const found = await createCapabilityProbe({ env })();
    expect(found.tools.map((tool) => tool.id)).toEqual(['fea-mesher', 'fea-solver', 'flow-solver', 'topology-solver', 'explicit-solver']);
    expect(found.tools.map((tool) => [tool.available, tool.version, tool.hint])).toEqual([
      [true, '6.2', undefined],
      [true, '2.21', undefined],
      [true, '0.1.0', undefined],
      [true, '0.1.0', undefined],
      [true, '0.1.0', undefined],
    ]);
    expect(found.kernel).toEqual({ active: 'none', exact: false, reason: 'No geometry kernel is installed yet.' });
  });

  it('a missing or unstartable executable is unavailable with a hint, never an error', async () => {
    env['LLULL_MESH_BIN'] = path.join(dir, 'absent');
    env['LLULL_CCX'] = 'llull-no-such-ccx';
    env['LLULL_COMPUTE'] = script('broken', 'echo "error while loading shared libraries" >&2; exit 127');
    const found = await createCapabilityProbe({ env })();
    for (const tool of found.tools) {
      expect(tool.available, tool.id).toBe(false);
      expect(tool.version).toBeUndefined();
      expect(tool.hint).toBeTruthy();
    }
    expect(toolOf(found, 'fea-solver')?.hint).toContain('CalculiX');
    expect(toolOf(found, 'flow-solver')?.hint).toContain('LLULL_COMPUTE');
  });

  it('keeps a successful probe until the executable changes', async () => {
    const counter = path.join(dir, 'runs');
    writeFileSync(counter, '');
    env['LLULL_CCX'] = script('counted', `echo run >> ${counter}; echo "Version 2.21"`);
    const probe = createCapabilityProbe({ env });
    await probe();
    await Promise.all([probe(), probe()]);
    const runs = async (): Promise<number> =>
      (await import('node:fs/promises')).readFile(counter, 'utf8').then((text) => text.split('run').length - 1);
    expect(await runs()).toBe(1);
    writeFileSync(env['LLULL_CCX'], `#!/bin/sh\necho run >> ${counter}; echo "Version 2.22"\n`);
    utimesSync(env['LLULL_CCX'], new Date(), new Date(Date.now() + 5000));
    expect(toolOf(await probe(), 'fea-solver')?.version).toBe('2.22');
    expect(await runs()).toBe(2);
  });

  it('retries a failed probe after its time to live (an installed library shows up without a restart)', async () => {
    const flag = path.join(dir, 'library');
    env['LLULL_CCX'] = script('late', `[ -f ${flag} ] && echo "Version 2.21" || exit 127`);
    let clock = 0;
    const probe = createCapabilityProbe({ env, now: () => clock });
    expect(toolOf(await probe(), 'fea-solver')?.available).toBe(false);
    writeFileSync(flag, '');
    expect(toolOf(await probe(), 'fea-solver')?.available).toBe(false);
    clock += FAILED_PROBE_TTL_MS;
    expect(toolOf(await probe(), 'fea-solver')?.available).toBe(true);
  });
});

describe('GET /capabilities', () => {
  afterAll(() => vi.unstubAllEnvs());

  it('answers the kernel and the five tools', async () => {
    const res = await request(app).get('/capabilities');
    expect(res.status).toBe(200);
    const body = res.body as Capabilities;
    expect(body.kernel.exact).toBe(false);
    expect(body.tools).toHaveLength(5);
    for (const tool of body.tools) expect(typeof tool.available).toBe('boolean');
  });

  it('needs the token when one is set, like /live/snapshot', async () => {
    vi.stubEnv('LLULL_AUTH_TOKEN', 'secret');
    expect((await request(app).get('/capabilities')).status).toBe(401);
    expect((await request(app).get('/capabilities').set('Authorization', 'Bearer secret')).status).toBe(200);
  });
});
