/** ExecutionContext.flowFiles over the CFD file store: render_view overlay `cfd` through the server context draws a stored slice; absent / damaged files draw nothing. */

import { afterAll, describe, expect, it, vi } from 'vitest';
import { mkdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cacheDir = vi.hoisted(() => {
  const dir = `${process.env['TMPDIR'] ?? '/tmp'}/llull-cfd-flow-port-${process.pid}`;
  process.env['LLULL_FEA_CACHE'] = dir;
  return dir;
});

import { cfdFileStore } from '../src/cfd/fileStore';
import { defaultFlowFilePort } from '../src/cfd/flowFilePort';
import { defaultFeArtifactStore } from '../src/fea/artifactStore';
import { serverContext } from '../src/host/serverContext';

afterAll(() => rmSync(cacheDir, { recursive: true, force: true }));

describe('defaultFlowFilePort', () => {
  const RESULT = 'e'.repeat(64);

  it('returns the stored bytes with the results that stored them, and names an absent or damaged file missing', () => {
    const store = cfdFileStore(defaultFeArtifactStore().directory);
    const hash = store.put(Buffer.from('LLSL-bytes'));
    store.tag(hash, RESULT, 'slice');
    store.tag(hash, RESULT, 'slice');
    store.tag(hash, 'f'.repeat(64), 'streamlines');
    store.tag('not a hash', RESULT, 'slice');
    // a torn earlier write (no trailing newline) cannot swallow the next owner: the list is rewritten whole
    writeFileSync(path.join(store.directory, `${'b2'.repeat(32)}.owners`), `${RESULT} slice`);
    store.tag('b2'.repeat(32), 'f'.repeat(64), 'streamlines');
    expect(store.owners('b2'.repeat(32))).toEqual([
      { resultsHash: RESULT, kind: 'slice' },
      { resultsHash: 'f'.repeat(64), kind: 'streamlines' },
    ]);
    const port = defaultFlowFilePort();
    const read = port.get(hash);
    expect(read.ok && Buffer.from(read.bytes).toString()).toBe('LLSL-bytes');
    expect(read.ok && read.owners).toEqual([
      { resultsHash: RESULT, kind: 'slice' },
      { resultsHash: 'f'.repeat(64), kind: 'streamlines' },
    ]);
    expect(port.get('c'.repeat(64))).toEqual({ ok: false, reason: 'missing' });
    expect(store.owners('zz')).toEqual([]);
    expect(store.owners('c'.repeat(64))).toEqual([]);
    writeFileSync(path.join(store.directory, `${hash}.bin`), 'tampered');
    expect(port.get(hash)).toEqual({ ok: false, reason: 'missing' });
  });

  it('refuses a file above the cap before reading it (sparse file over the cap, never loaded)', () => {
    const store = cfdFileStore(defaultFeArtifactStore().directory);
    const hash = 'a1'.repeat(32);
    mkdirSync(store.directory, { recursive: true });
    const file = path.join(store.directory, `${hash}.bin`);
    writeFileSync(file, '');
    truncateSync(file, 1024);
    expect(defaultFlowFilePort(512).get(hash)).toEqual({ ok: false, reason: 'too_large' });
    expect(defaultFlowFilePort(2048).get(hash)).toEqual({ ok: false, reason: 'missing' });
  });

  it('is installed in the server execution context', () => {
    expect(serverContext().flowFiles).toBeTruthy();
  });
});
