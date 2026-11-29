/**
 * KI7: packages/protocol/src/bindings/ is generated from the registry and must not go stale. `npm run bindings` rewrites
 * it (this suite with LLULL_WRITE_BINDINGS=1); otherwise the committed file must equal the generated text (line endings ignored).
 */

import { describe, expect, it } from 'vitest';
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { listCommands } from '@core/commands/registry';
import { commandBindingFiles } from '../../../scripts/commandBindings';

const BINDINGS_DIR = path.resolve(__dirname, '../../../packages/protocol/src/bindings');
const lf = (text: string): string => text.replace(/\r\n/g, '\n');

describe('packages/protocol/src/bindings', () => {
  const files = commandBindingFiles();
  const generated = Object.values(files).join('\n');
  if (process.env['LLULL_WRITE_BINDINGS'] === '1') {
    rmSync(BINDINGS_DIR, { recursive: true, force: true });
    mkdirSync(BINDINGS_DIR, { recursive: true });
    for (const [name, text] of Object.entries(files)) writeFileSync(path.join(BINDINGS_DIR, name), text);
  }

  it('types every registered command once', () => {
    for (const def of listCommands()) expect(generated.split(`\n  ${def.name}: `).length - 1).toBe(1);
  });

  it('is up to date (regenerate with: npm run bindings)', () => {
    expect(readdirSync(BINDINGS_DIR).sort(), 'bindings files are stale: run npm run bindings').toEqual(Object.keys(files).sort());
    for (const [name, text] of Object.entries(files))
      expect(lf(readFileSync(path.join(BINDINGS_DIR, name), 'utf8')), `${name} is stale: run npm run bindings`).toBe(lf(text));
  });
});
