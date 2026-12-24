/**
 * Hardening of the exchange: secret-free Python child environment, symlink-proof exchange
 * directory (the files port), and the structured exportStepFile used by both the export_step tool and GET /export/step.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { getGeometryKernel, setGeometryKernel } from '@core/geometry/kernel';
import { exportStepFile, type ExchangeFilesPort } from '@protocol/index';
import { bridgeEnvironment } from '../src/exchange/pythonExchange';
import { createExchangeFilesPort } from '../src/exchange/exchangeFiles';
import { FAKE_STEP_TEXT, fakeStepKernel } from './exchangeTestSupport';

let scratch: string;

/** Why this OS account cannot create symbolic links (Windows without Developer Mode or the privilege: EPERM), or null when it can. */
function symlinkRefusal(): string | null {
  const probe = mkdtempSync(path.join(tmpdir(), 'llull-symlink-probe-'));
  try {
    writeFileSync(path.join(probe, 'target'), '');
    symlinkSync(path.join(probe, 'target'), path.join(probe, 'link'));
    return null;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EACCES') return `the OS refuses symlink creation (${code}; on Windows enable Developer Mode)`;
    throw error;
  } finally {
    rmSync(probe, { recursive: true, force: true });
  }
}

const symlinkSkipReason = symlinkRefusal();
if (symlinkSkipReason !== null) console.warn(`exchange directory symlink confinement skipped: ${symlinkSkipReason}`);

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'llull-hardening-'));
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

describe('bridgeEnvironment', () => {
  it('passes interpreter essentials and drops server secrets', () => {
    const env = bridgeEnvironment({
      PATH: '/usr/bin',
      HOME: '/home/u',
      LANG: 'C.UTF-8',
      LC_ALL: 'C',
      PYTHONPATH: '/opt/py',
      VIRTUAL_ENV: '/venv',
      LLULL_AUTH_TOKEN: 'secret',
      ANTHROPIC_API_KEY: 'sk-secret',
      AWS_SECRET_ACCESS_KEY: 'x',
    });
    expect(Object.keys(env).sort()).toEqual(['HOME', 'LANG', 'LC_ALL', 'PATH', 'PYTHONPATH', 'VIRTUAL_ENV'].sort());
  });

  it('keeps the Windows spelling of the essentials (Path, SystemRoot, ComSpec), so ccx finds its DLLs and Python starts', () => {
    const env = bridgeEnvironment({
      Path: 'C:\\tools',
      SystemRoot: 'C:\\Windows',
      ComSpec: 'cmd.exe',
      TEMP: 't',
      LLULL_AUTH_TOKEN: 'secret',
    });
    expect(Object.keys(env).sort()).toEqual(['ComSpec', 'Path', 'SystemRoot', 'TEMP']);
  });
});

describe.skipIf(symlinkSkipReason !== null)('exchange directory symlink confinement', () => {
  let root: string;
  let outside: string;
  let port: ExchangeFilesPort;

  beforeAll(async () => {
    root = path.join(scratch, 'exchange');
    outside = path.join(scratch, 'outside');
    await mkdir(root, { recursive: true });
    await mkdir(outside, { recursive: true });
    await writeFile(path.join(outside, 'secret.txt'), 'top secret');
    await symlink(path.join(outside, 'secret.txt'), path.join(root, 'leak.step'));
    await symlink(outside, path.join(root, 'linked-dir'));
    const files = createExchangeFilesPort(root);
    if (files === null) throw new Error('expected a files port');
    port = files;
  });

  it('refuses to read through a symlink that points outside', async () => {
    await expect(port.readExchangeFile('leak.step', 'utf8')).rejects.toThrow(/outside the exchange/);
  });

  it('refuses to write into a symlinked directory outside', async () => {
    await expect(port.writeExchangeFile('linked-dir/x.step', 'AAAA')).rejects.toThrow(/outside the exchange/);
  });

  it('refuses to overwrite a symlink', async () => {
    await expect(port.writeExchangeFile('leak.step', 'AAAA')).rejects.toThrow(/symbolic link/);
    expect(await readFile(path.join(outside, 'secret.txt'), 'utf8')).toBe('top secret');
  });

  it('still reads and writes regular files inside', async () => {
    const written = await port.writeExchangeFile('ok.step', Buffer.from('hello').toString('base64'));
    expect(written).toBe(path.join(root, 'ok.step'));
    expect(await port.readExchangeFile('ok.step', 'utf8')).toBe('hello');
  });
});

describe('exportStepFile', () => {
  const withBox = execute(createEmptyDocument(), 'add_box', { size: [1, 2, 3] }).document;
  const installed = getGeometryKernel();
  beforeAll(() => setGeometryKernel(fakeStepKernel()));
  afterAll(() => setGeometryKernel(installed));

  it('returns the STEP payload with the sanitised base name', async () => {
    const file = await exportStepFile(() => withBox, null, { name: '../part one' });
    expect('error' in file).toBe(false);
    if ('error' in file) return;
    expect(file.fileName).toBe('part_one.step');
    expect(Buffer.from(file.stepBase64, 'base64').toString()).toBe(FAKE_STEP_TEXT);
    expect(file.summary).toMatch(/1 solid\(s\)/);
  });

  it('reports an empty model as an error of the model, and a missing kernel as unavailable', async () => {
    const empty = await exportStepFile(() => createEmptyDocument(), null, {});
    expect(empty).toEqual({ error: expect.stringMatching(/^export_step: /), unavailable: false });
    setGeometryKernel(null);
    try {
      expect(await exportStepFile(() => withBox, null, {})).toEqual({
        error: expect.stringMatching(/kernel not available/),
        unavailable: true,
        reason: expect.objectContaining({ code: 'CMD_KERNEL_UNAVAILABLE' }),
      });
    } finally {
      setGeometryKernel(fakeStepKernel());
    }
  });
});
