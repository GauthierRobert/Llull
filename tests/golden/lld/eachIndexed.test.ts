/** Golden: `each` + indexed `check of=alias[i]` in one `.lld` design; applies, passes its checks, and replays to the same document. */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { CheckResult } from '@design/checks';

const source = readFileSync(join(import.meta.dirname, 'eachIndexed.lld'), 'utf8');

beforeAll(async () => {
  setGeometryKernel(await createManifoldKernel());
});
afterAll(() => setGeometryKernel(null));

describe('golden: each + indexed check', () => {
  it('applies with every check passing, deterministically', () => {
    const first = execute(createEmptyDocument(), 'apply_design', { source });
    expect(first.error, first.summary).toBeUndefined();
    const checks = (first.data as { checks: CheckResult[] }).checks;
    expect(checks.map((c) => [c.of, c.pass])).toEqual([
      ['all[0]', true],
      ['all[2]', true],
      ['all[-1]', true],
      ['all[count-1]', true],
      ['lifted[0]', true],
    ]);
    const second = execute(createEmptyDocument(), 'apply_design', { source });
    expect(second.document).toEqual(first.document);
  });

  it('replay_history re-mints identical ids and entities', () => {
    const applied = execute(createEmptyDocument(), 'apply_design', { source });
    const replayed = execute(applied.document, 'replay_history', {});
    expect(replayed.error, replayed.summary).toBeUndefined();
    expect(replayed.document.order).toEqual(applied.document.order);
    expect(replayed.document.entities).toEqual(applied.document.entities);
  });
});
