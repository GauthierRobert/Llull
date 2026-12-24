/**
 * Unit tests for pythonExchange.ts + exchangeFiles.ts — config parsing, path confinement, bridge failure modes
 * (driven by a fake "python": node running a tiny script) and the exchange-directory I/O (no Python needed).
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { chmod, mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  callBridge,
  codeExecutionAllowed,
  createPythonExchangePort,
  exchangeOptionsFromEnv,
  pythonExchangeConfigFromEnv,
  type PythonExchangeConfig,
} from '../src/exchange/pythonExchange';
import { createExchangeFilesPort, resolveInside } from '../src/exchange/exchangeFiles';

let scratch: string;

beforeAll(async () => {
  scratch = await mkdtemp(path.join(tmpdir(), 'llull-pyx-'));
});

afterAll(async () => {
  await rm(scratch, { recursive: true, force: true });
});

async function script(name: string, body: string): Promise<string> {
  const file = path.join(scratch, name);
  await writeFile(file, body, 'utf8');
  return file;
}

describe('pythonExchangeConfigFromEnv', () => {
  it('defaults to python3, 120 s', () => {
    const config = pythonExchangeConfigFromEnv({});
    expect(config).not.toBeNull();
    expect(config?.python).toBe('python3');
    expect(config?.build123dPython).toBe('python3');
    expect(config?.timeoutMs).toBe(120_000);
    expect(config?.bridgeScript.endsWith(path.join('python', 'llull_bridge.py'))).toBe(true);
  });

  it('returns null when LLULL_PYTHON=off', () => {
    expect(pythonExchangeConfigFromEnv({ LLULL_PYTHON: 'off' })).toBeNull();
  });

  it('build123d python falls back to LLULL_PYTHON, and can be overridden', () => {
    expect(pythonExchangeConfigFromEnv({ LLULL_PYTHON: '/opt/py' })?.build123dPython).toBe('/opt/py');
    const config = pythonExchangeConfigFromEnv({ LLULL_PYTHON: '/opt/py', LLULL_PYTHON_BUILD123D: '/opt/b123/bin/python' });
    expect(config?.python).toBe('/opt/py');
    expect(config?.build123dPython).toBe('/opt/b123/bin/python');
  });

  it('parses LLULL_PYTHON_TIMEOUT_MS and ignores junk / non-positive values', () => {
    expect(pythonExchangeConfigFromEnv({ LLULL_PYTHON_TIMEOUT_MS: '2500' })?.timeoutMs).toBe(2500);
    for (const junk of ['abc', '0', '-5', '']) {
      expect(pythonExchangeConfigFromEnv({ LLULL_PYTHON_TIMEOUT_MS: junk })?.timeoutMs).toBe(120_000);
    }
  });

  it('wires the exchange directory independently of Python: LLULL_PYTHON=off keeps the files port, empty LLULL_EXCHANGE_DIR means none', () => {
    const off = exchangeOptionsFromEnv({ LLULL_PYTHON: 'off', LLULL_EXCHANGE_DIR: 'rel/dir' });
    expect(off.port).toBeNull();
    expect(off.files).not.toBeNull();
    expect(exchangeOptionsFromEnv({ LLULL_EXCHANGE_DIR: '' }).files).toBeNull();
  });
});

describe('codeExecutionAllowed', () => {
  it('is true only for exactly "1"', () => {
    expect(codeExecutionAllowed({ LLULL_ALLOW_CODE_EXECUTION: '1' })).toBe(true);
    for (const value of [undefined, '', '0', 'true', 'yes', ' 1']) {
      const env = value === undefined ? {} : { LLULL_ALLOW_CODE_EXECUTION: value };
      expect(codeExecutionAllowed(env)).toBe(false);
    }
  });
});

describe('resolveInside', () => {
  const root = path.resolve('/srv/exchange');

  it('resolves plain and nested relative paths inside the root', () => {
    expect(resolveInside(root, 'a.step')).toBe(path.join(root, 'a.step'));
    expect(resolveInside(root, 'sub/dir/a.step')).toBe(path.join(root, 'sub/dir/a.step'));
    expect(resolveInside(root, 'sub/../a.step')).toBe(path.join(root, 'a.step'));
  });

  it('rejects traversal out of the root', () => {
    expect(() => resolveInside(root, '../secret')).toThrow(/inside the exchange directory/);
    expect(() => resolveInside(root, 'sub/../../secret')).toThrow(/inside/);
    expect(() => resolveInside(root, '..')).toThrow(/inside/);
  });

  it('rejects absolute paths, even ones pointing into the root', () => {
    expect(() => resolveInside(root, '/etc/passwd')).toThrow(/inside/);
    expect(() => resolveInside(root, path.join(root, 'a.step'))).toThrow(/inside/);
  });

  it('does not treat a sibling directory sharing the root prefix as inside', () => {
    expect(() => resolveInside(root, '../exchange-evil/a.step')).toThrow(/inside/);
  });
});

describe('callBridge with a fake python', () => {
  it('returns the parsed JSON response and forwards the request on stdin', async () => {
    const echo = await script(
      'echo.js',
      `let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{process.stdout.write(JSON.stringify({ok:true,echo:JSON.parse(s)}))});`,
    );
    const response = await callBridge(process.execPath, echo, { op: 'probe', n: 3 }, 10_000);
    expect(response).toEqual({ ok: true, echo: { op: 'probe', n: 3 } });
  });

  it('rejects when stdout is not JSON, including the stderr tail', async () => {
    const garbage = await script('garbage.js', `console.error('boom detail');process.stdout.write('not json at all');`);
    await expect(callBridge(process.execPath, garbage, { op: 'probe' }, 10_000)).rejects.toThrow(
      /exited with code 0 without a response\. boom detail/,
    );
  });

  it('rejects with the exit code when the process fails', async () => {
    const failing = await script('fail.js', `console.error('traceback here');process.exit(3);`);
    await expect(callBridge(process.execPath, failing, { op: 'probe' }, 10_000)).rejects.toThrow(
      /code 3 without a response\. traceback here/,
    );
  });

  it('kills the process and rejects past the timeout', async () => {
    const sleeper = await script('sleep.js', `process.stdin.resume();setTimeout(()=>{},60000);`);
    const started = Date.now();
    await expect(callBridge(process.execPath, sleeper, { op: 'probe' }, 300)).rejects.toThrow(/timed out after 300 ms/);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('rejects with a helpful message when the executable is missing', async () => {
    await expect(callBridge('/nonexistent/python-xyz', 'bridge.py', { op: 'probe' }, 5000)).rejects.toThrow(
      /cannot start Python "\/nonexistent\/python-xyz".*LLULL_PYTHON/,
    );
  });

  it('tolerates a process that exits without reading stdin', async () => {
    const early = await script('early.js', `process.stdout.write('{"ok":true}');process.exit(0);`);
    const big = { op: 'run', source: 'x'.repeat(5_000_000) };
    const response = await callBridge(process.execPath, early, big, 10_000);
    expect(response.ok).toBe(true);
  });
});

describe('createPythonExchangePort', () => {
  async function portWith(bridgeBody: string): Promise<ReturnType<typeof createPythonExchangePort>> {
    const config: PythonExchangeConfig = {
      python: process.execPath,
      build123dPython: process.execPath,
      timeoutMs: 10_000,
      bridgeScript: await script('port-bridge.js', bridgeBody),
    };
    return createPythonExchangePort(config);
  }

  const fakeBridge = `
let s='';process.stdin.on('data',d=>s+=d).on('end',()=>{
  const r=JSON.parse(s);
  if(r.op==='run'&&r.source==='raise') return process.stdout.write(JSON.stringify({ok:false,error:"ModuleNotFoundError: No module named 'cadquery'"}));
  if(r.op==='run') return process.stdout.write(JSON.stringify({ok:true,trace:{lang:r.language,keys:Object.keys(r).sort()},traced:true,log:'hi'}));
});`;

  it('runProgram sends op run (no STEP request) and maps the bridge response (trace, traced, log)', async () => {
    const port = await portWith(fakeBridge);
    expect(await port.runProgram({ language: 'cadquery', source: 'x' })).toEqual({
      trace: { lang: 'cadquery', keys: ['language', 'op', 'source'] },
      traced: true,
      log: 'hi',
    });
    expect((await port.runProgram({ language: 'build123d', source: 'x' })).trace).toMatchObject({ lang: 'build123d' });
  });

  it('turns a bridge ok:false into an Error with an install hint for missing modules', async () => {
    const port = await portWith(fakeBridge);
    await expect(port.runProgram({ language: 'cadquery', source: 'raise' })).rejects.toThrow(
      /No module named 'cadquery'.*pip install cadquery/,
    );
  });

  // POSIX-only: the build123d python is a `#!/bin/sh` wrapper made executable with chmod, which Windows cannot spawn.
  it.skipIf(process.platform === 'win32')('routes build123d to the build123d python', async () => {
    const scriptA = await script('which-a.js', `process.stdout.write('{"ok":true,"trace":"A","traced":true,"log":""}')`);
    const scriptB = await script('which-b.js', `process.stdout.write('{"ok":true,"trace":"B","traced":true,"log":""}')`);
    const wrapper = await script('wrapper.sh', `#!/bin/sh\nexec "${process.execPath}" "${scriptB}"\n`);
    await chmod(wrapper, 0o755);
    const port = createPythonExchangePort({ python: process.execPath, build123dPython: wrapper, timeoutMs: 10_000, bridgeScript: scriptA });
    expect((await port.runProgram({ language: 'cadquery', source: '' })).trace).toBe('A');
    expect((await port.runProgram({ language: 'build123d', source: '' })).trace).toBe('B');
  });
});

describe('createExchangeFilesPort', () => {
  it('is null without an exchange dir', () => {
    expect(createExchangeFilesPort(null)).toBeNull();
  });

  it('writes and reads files inside the exchange dir, creating it, and confines paths', async () => {
    const dir = path.join(scratch, 'exchange', 'nested');
    const files = createExchangeFilesPort(dir);
    if (files === null) throw new Error('expected a files port');
    const written = await files.writeExchangeFile('part.step', Buffer.from('HELLO').toString('base64'));
    expect(written).toBe(path.join(dir, 'part.step'));
    expect((await stat(written)).isFile()).toBe(true);
    expect(await readFile(written, 'utf8')).toBe('HELLO');
    expect(await files.readExchangeFile('part.step', 'base64')).toBe(Buffer.from('HELLO').toString('base64'));
    expect(await files.readExchangeFile('part.step', 'utf8')).toBe('HELLO');
    await expect(files.readExchangeFile('../outside', 'utf8')).rejects.toThrow(/inside/);
    await expect(files.writeExchangeFile('../outside.step', 'QUJD')).rejects.toThrow(/inside/);
    await expect(files.readExchangeFile('missing.step', 'utf8')).rejects.toThrow(/ENOENT/);
  });
});
