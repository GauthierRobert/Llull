/** The start-up probe answers `calculixIdentity` without a second, blocking start of the program. */
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { calculixIdentity } from '../src/fea/solverIdentity';
import { warmEngineVersions } from '../src/host/warmEngineVersions';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function fakeCcx(): { executable: string; starts: () => number } {
  const folder = mkdtempSync(path.join(tmpdir(), 'llull-ccx-'));
  folders.push(folder);
  const executable = path.join(folder, 'ccx');
  const log = path.join(folder, 'starts');
  writeFileSync(log, '');
  writeFileSync(executable, `#!/bin/sh\necho x >> '${log}'\necho 'This is Version 2.21'\n`);
  chmodSync(executable, 0o755);
  return { executable, starts: () => readFileSync(log, 'utf8').split('\n').filter(Boolean).length };
}

describe.skipIf(process.platform === 'win32')('warmEngineVersions', () => {
  it('probes the solver once; the command that asks later starts nothing', async () => {
    const ccx = fakeCcx();
    const env = { ...process.env, LLULL_CCX: ccx.executable };
    await warmEngineVersions(env);
    expect(ccx.starts()).toBe(1);
    expect(calculixIdentity(env)).toEqual({ id: 'calculix', version: '2.21' });
    expect(ccx.starts()).toBe(1);
  });

  it('a missing solver is no failure: it reads as absent', async () => {
    const env = { ...process.env, LLULL_CCX: '/nonexistent/ccx' };
    await expect(warmEngineVersions(env)).resolves.toBeUndefined();
    expect(calculixIdentity(env)).toBeNull();
  });
});
