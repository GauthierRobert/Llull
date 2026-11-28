/**
 * V5 exchange gate (RV1 §7): export_usd output passes `usdchecker` (OpenUSD compliance checker). Optional external tool, skipped with a note when absent
 * (counted by tests/requireTool.ts; `LLULL_REQUIRE_TOOLS=oracle` turns the skip into a failure). Locate it with
 *   LLULL_USDCHECKER=/path/to/usdchecker                          (an OpenUSD build; called as `usdchecker FILE`), or
 *   LLULL_USDCHECKER_PYTHON=/path/to/venv/bin/python               (a python with pip `usd-core` <= 25.11: runs tests/helpers/usdchecker.py), or
 *   `usdchecker` on PATH.
 * Newer usd-core wheels removed pxr.UsdUtils.ComplianceChecker, so they cannot run it.
 */

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { base64ToUint8Array } from '@lib/base64';
import { requireTool } from '../../requireTool';
import { usdFixture } from '../../helpers/usdFixtures';

const SCRIPT = join(process.cwd(), 'tests', 'helpers', 'usdchecker.py');

/** The command line prefix that checks one file, or null when no checker is available. */
function findChecker(): string[] | null {
  const direct = process.env['LLULL_USDCHECKER'];
  if (direct !== undefined && direct !== '') return [direct];
  const python = process.env['LLULL_USDCHECKER_PYTHON'];
  if (python !== undefined && python !== '') {
    const probe = spawnSync(python, ['-c', 'from pxr.UsdUtils import ComplianceChecker'], { encoding: 'utf8' });
    return probe.status === 0 ? [python, SCRIPT] : null;
  }
  return spawnSync('usdchecker', ['--help'], { encoding: 'utf8' }).status === 0 ? ['usdchecker'] : null;
}

const checker = findChecker();
const dir = mkdtempSync(join(tmpdir(), 'llull-usdchecker-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** Runs the checker; the output lists every error / failed check. */
function check(file: string): { status: number | null; output: string } {
  const [command = '', ...args] = checker ?? [];
  const run = spawnSync(command, [...args, file], { encoding: 'utf8' });
  return { status: run.status, output: `${run.stdout}${run.stderr}` };
}

const SUBSETS: ReadonlyArray<[string, (ids: readonly string[]) => string[]]> = [
  ['the whole fixture', () => []],
  ['a box', (ids) => ids.slice(0, 1)],
  ['a mesh with uvs and normals, textured material', (ids) => ids.filter((id) => id === 'tetra')],
];

describe.skipIf(requireTool('oracle:usdchecker', checker !== null))('export_usd passes usdchecker', () => {
  const { doc, ctx, assets } = usdFixture();

  it.each(SUBSETS)('usdz of %s', (name, pick) => {
    const entityIds = pick(doc.order);
    const result = execute(doc, 'export_usd', { format: 'usdz', ...(entityIds.length > 0 ? { entityIds } : {}) }, ctx);
    const file = join(dir, `${name.replace(/\W+/g, '_')}.usdz`);
    writeFileSync(file, base64ToUint8Array((result.data as { base64: string }).base64) ?? new Uint8Array());
    const run = check(file);
    expect(run.output.split('\n').filter((line) => /^(ERROR|FAILED)/.test(line))).toEqual([]);
    expect(run.status, run.output).toBe(0);
  });

  it('usda of the whole fixture, with its textures next to it', () => {
    const result = execute(doc, 'export_usd', { format: 'usda' }, ctx);
    const data = result.data as { text: string; textureFiles: Array<{ path: string; key: string }> };
    const file = join(dir, 'fixture.usda');
    writeFileSync(file, data.text);
    for (const texture of data.textureFiles) {
      mkdirSync(dirname(join(dir, texture.path)), { recursive: true });
      writeFileSync(join(dir, texture.path), assets.readImage(texture.key) ?? new Uint8Array());
    }
    const run = check(file);
    expect(run.status, run.output).toBe(0);
  });
});

describe('usdchecker lookup', () => {
  it('is a normal test (always runs): the helper script ships next to the test', () => {
    expect(SCRIPT.endsWith('usdchecker.py')).toBe(true);
  });
});
