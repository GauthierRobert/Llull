/** `file=PATH` of bind_data_source / refresh_data_source through the CLI: the file goes to the mesh asset store, the document keeps the 64 hex key. */

import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { setTimeSeriesPort } from '@core/geometry/timeSeries';

const ROOT = mkdtempSync(path.join(tmpdir(), 'llull-cli-twin-'));
process.env['LLULL_MESH_CACHE'] = path.join(ROOT, 'mesh');
process.env['LLULL_SERIES_CACHE'] = path.join(ROOT, 'series');

import { EXIT_COMMAND_ERROR, EXIT_OK, runCli, type CliIo } from '../src/cli/main';
import { withFileContent } from '../src/cli/exchange';
import { installSeriesStore } from '../src/series/install';

afterAll(() => {
  setTimeSeriesPort(null);
  rmSync(ROOT, { recursive: true, force: true });
});

const io = (out: string[]): CliIo => ({
  stdout: (text) => out.push(text),
  stderr: (text) => out.push(text),
  readStdin: () => Promise.resolve(''),
  env: {},
  prepareKernel: async () => undefined,
});

describe('file= of the twin commands', () => {
  const csv = Buffer.from('time,a\n2026-11-28T10:00:00Z,1\n2026-11-28T10:01:00Z,3\n');
  const file = path.join(ROOT, 'plant.csv');
  writeFileSync(file, csv);
  const key = createHash('sha256').update(csv).digest('hex');

  it('maps file to fileKey for both commands and keeps an explicit text', () => {
    for (const tool of ['bind_data_source', 'refresh_data_source']) {
      const params = withFileContent(tool, { id: 's', file }) as Record<string, unknown>;
      expect(params).toEqual({ id: 's', fileKey: key });
    }
    expect(withFileContent('bind_data_source', { text: 'time,a\n1,1', path: '/x.csv' })).toEqual({ text: 'time,a\n1,1', path: '/x.csv' });
  });

  it('binds and refreshes a file source; the saved document holds the key, not the data', async () => {
    installSeriesStore();
    const doc = path.join(ROOT, 'twin.llull');
    const out: string[] = [];
    expect(await runCli(['bind_data_source', 'id=s', `file=${file}`, '--doc', doc], io(out))).toBe(EXIT_OK);
    expect(out.join('')).toContain('a: 2 samples');
    const saved = readFileSync(doc, 'utf8');
    expect(saved).toContain('"batch"');
    expect(saved).not.toContain(key);
    expect(saved).not.toContain('2026-11-28T10:01:00Z,3');
    expect(existsSync(path.join(ROOT, 'mesh', 'files', key))).toBe(true);
    expect(await runCli(['refresh_data_source', 'id=s', `file=${file}`, 'append=true', '--doc', doc], io([]))).toBe(EXIT_OK);
    expect(readFileSync(doc, 'utf8')).toContain('"append":true');
  });

  it('a missing file is a usage error and an unknown fileKey is TWIN_ASSET_UNAVAILABLE', async () => {
    const out: string[] = [];
    expect(
      await runCli(['bind_data_source', `file=${path.join(ROOT, 'nope.csv')}`, '--doc', path.join(ROOT, 'x.llull')], io(out)),
    ).not.toBe(EXIT_OK);
    const unknown = await runCli(['bind_data_source', `fileKey=${'a'.repeat(64)}`, '--doc', path.join(ROOT, 'y.llull'), '--json'], io(out));
    expect(unknown).toBe(EXIT_COMMAND_ERROR);
    expect(out.join('')).toContain('TWIN_ASSET_UNAVAILABLE');
  });
});
