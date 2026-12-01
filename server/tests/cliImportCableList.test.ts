/** `llull import_cable_list file=<path>` reads the cable list CSV from disk (one FILE_PARAMS row) and stores the cables in the document file. */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { EXIT_OK, runCli, type CliIo } from '../src/cli/main';

const CSV = 'tag,odMm,bendFactor,segregation,fromPoint,toPoint\nC-1,20,8,lv_power,0 0 0,10 0 0\nC-2,12,6,control,0 0 0,10 5 0\n';

function capture(): { io: CliIo; out: string[] } {
  const out: string[] = [];
  return {
    out,
    io: {
      stdout: (text) => out.push(text),
      stderr: (text) => out.push(text),
      readStdin: () => Promise.resolve(''),
      env: {},
      prepareKernel: () => Promise.resolve(),
    },
  };
}

describe('llull CLI: cable list files', () => {
  it('import_cable_list file= stores every row as a cable', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'llull-cables-'));
    const file = path.join(dir, 'cables.csv');
    const doc = path.join(dir, 'a.llull');
    writeFileSync(file, CSV);
    const run = capture();
    expect(await runCli(['import_cable_list', `file=${file}`, '--doc', doc], run.io)).toBe(EXIT_OK);
    expect(run.out[0]).toMatch(/Imported 2 cable\(s\): C-1 \.\. C-2/);
    const cables = Object.values(deserializeDocument(readFileSync(doc, 'utf8')).systems?.electrical?.cables ?? {});
    expect(cables.map((cable) => cable.tag)).toEqual(['C-1', 'C-2']);
  });
});
