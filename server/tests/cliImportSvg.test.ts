/** `llull import_svg file=<path>` reads the SVG text from disk (one FILE_PARAMS row) and stores 2D entities in the document file. */

import { describe, expect, it } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deserializeDocument } from '@core/commands/persistence/serialization';
import { EXIT_OK, runCli, type CliIo } from '../src/cli/main';

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="10mm" height="10mm" viewBox="0 0 10 10"><circle cx="5" cy="5" r="2"/></svg>';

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

describe('llull CLI: SVG files', () => {
  it('import_svg file= creates the drawing in the document', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'llull-svg-'));
    const svg = path.join(dir, 'a.svg');
    const doc = path.join(dir, 'a.llull');
    writeFileSync(svg, SVG);
    const run = capture();
    expect(await runCli(['import_svg', `file=${svg}`, '--doc', doc], run.io)).toBe(EXIT_OK);
    expect(run.out[0]).toMatch(/Imported SVG.*1 circle/);
    const entities = Object.values(deserializeDocument(readFileSync(doc, 'utf8')).entities);
    expect(entities.map((e) => e.kind)).toEqual(['circle']);
  });
});
