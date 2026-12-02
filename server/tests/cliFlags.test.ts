/** Unknown CLI flags are refused (exit 2, nothing run) with a "did you mean" and the valid flags; every flag the CLI reads is known. */

import { mkdtempSync, readdirSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { parseArgv, unknownFlagError } from '../src/cli/argv';
import { EXIT_OK, EXIT_USAGE, runCli, type CliIo } from '../src/cli/main';

function capture(): { io: CliIo; out: string[]; err: string[] } {
  const out: string[] = [];
  const err: string[] = [];
  return {
    out,
    err,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => err.push(text),
      readStdin: () => Promise.resolve(''),
      env: {},
      prepareKernel: () => Promise.resolve(),
    },
  };
}

describe('unknown flags', () => {
  it('a mistyped --dry-run is refused before the command runs: exit 2, nothing written, a did-you-mean and the valid flags', async () => {
    const doc = path.join(mkdtempSync(path.join(tmpdir(), 'llull-flags-')), 'a.llull');
    const c = capture();
    expect(await runCli(['exec', 'add_layer', 'name=Walls', '--dry-rn', '--doc', doc], c.io)).toBe(EXIT_USAGE);
    expect(existsSync(doc)).toBe(false);
    expect(c.out).toEqual([]);
    expect(c.err[0]).toContain('unknown flag --dry-rn (did you mean --dry-run?)');
    expect(c.err[0]).toContain('Nothing was run.');
    expect(c.err[0]).toMatch(/Valid flags: .*--app .*--doc .*--dry-run .*--json/);
  });

  it('names a tool param given as a flag and shows it as key=value', async () => {
    const c = capture();
    expect(await runCli(['add_box', '--size', '[1,1,1]'], c.io)).toBe(EXIT_USAGE);
    expect(c.err[0]).toContain('--size is not a flag: pass tool params as key=value (size=[1,1,1]).');
  });

  it('accepts every known flag and a flag a subcommand translates itself', async () => {
    expect(unknownFlagError(parseArgv(['exec', 'add_box', '--json', '--dry-run', '--timeout', '5', '--progress']), [])).toBeNull();
    expect(unknownFlagError(parseArgv(['mesh', 'import', 'a.stl', '--units', 'mm']), [], ['units'])).toBeNull();
    expect(unknownFlagError(parseArgv(['--zzzzzz']), [])).toMatch(/^unknown flag --zzzzzz\. Nothing was run\./);
    const c = capture();
    expect(await runCli(['list', 'core', '--json'], c.io)).toBe(EXIT_OK);
  });

  it('knows every flag a CLI source file reads (a new flag must be added to the table in argv.ts)', () => {
    const dir = path.join(__dirname, '..', 'src', 'cli');
    const read = /\b(?:booleanFlag|stringFlag|numberFlag|vectorFlag|integerFlag|required)\(\w+, '([a-z0-9-]+)'/g;
    const names = new Set<string>();
    for (const file of readdirSync(dir).filter((name) => name.endsWith('.ts')))
      for (const match of readFileSync(path.join(dir, file), 'utf8').matchAll(read)) names.add(match[1] ?? '');
    expect(names.size).toBeGreaterThan(40);
    const unknown = [...names].filter((name) => unknownFlagError(parseArgv([`--${name}=x`]), []) !== null);
    expect(unknown).toEqual([]);
  });
});
