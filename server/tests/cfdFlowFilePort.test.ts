/** ExecutionContext.flowFiles over the CFD file store: render_view overlay `cfd` through the server context draws a stored slice; absent / damaged files draw nothing. */

import { afterAll, describe, expect, it, vi } from 'vitest';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const cacheDir = vi.hoisted(() => {
  const dir = `${process.env['TMPDIR'] ?? '/tmp'}/llull-cfd-flow-port-${process.pid}`;
  process.env['LLULL_FEA_CACHE'] = dir;
  return dir;
});

import { cfdFileStore } from '../src/cfd/fileStore';
import { defaultFlowFilePort } from '../src/cfd/flowFilePort';
import { defaultFeArtifactStore } from '../src/fea/artifactStore';
import { serverContext } from '../src/fea/context';

afterAll(() => rmSync(cacheDir, { recursive: true, force: true }));

describe('defaultFlowFilePort', () => {
  it('returns the stored bytes, null for an absent hash and null for a damaged file', () => {
    const store = cfdFileStore(defaultFeArtifactStore().directory);
    const hash = store.put(Buffer.from('LLSL-bytes'));
    const port = defaultFlowFilePort();
    expect(Buffer.from(port.get(hash) ?? []).toString()).toBe('LLSL-bytes');
    expect(port.get('c'.repeat(64))).toBeNull();
    writeFileSync(path.join(store.directory, `${hash}.bin`), 'tampered');
    expect(port.get(hash)).toBeNull();
  });

  it('is installed in the server execution context', () => {
    expect(serverContext().flowFiles).not.toBeNull();
    expect(serverContext().flowFiles).not.toBeUndefined();
  });
});
