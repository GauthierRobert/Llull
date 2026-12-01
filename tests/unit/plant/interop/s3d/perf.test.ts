/** Plant 11 S3D, TECHNICAL_SPEC §9: check_s3d_export (L0-L3, all routes) and export_s3d_package on 20 000 objects / 2 000 lines / 5 000 members. */

import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { PERF_LINES, perfPlant } from './perfFixture';

/** Spec budget 2 s on the reference machine; the bound is generous so a loaded CI runner stays green while a quadratic scan (11 s+) fails. */
const BOUND_MS = 8000;

let doc: CadDocument;
const timed = <T>(run: () => T): [T, number] => {
  const started = performance.now();
  const result = run();
  return [result, performance.now() - started];
};

beforeAll(() => {
  doc = perfPlant();
}, 60000);

describe('S3D performance on 20 000 objects', () => {
  it('check_s3d_export over every route and layer L0-L3 stays near the spec budget, cold and warm', () => {
    const [cold, coldMs] = timed(() => execute(doc, 'check_s3d_export', { layers: ['L0', 'L1', 'L2', 'L3'], limit: 1 }));
    const [, warmMs] = timed(() => execute(doc, 'check_s3d_export', { layers: ['L0', 'L1', 'L2', 'L3'], limit: 1 }));
    expect(cold.rejected, cold.summary).toBeUndefined();
    expect((cold.data as { routes: string[] }).routes).toEqual(['reference', 'steel', 'piping']);
    expect(coldMs).toBeLessThan(BOUND_MS);
    expect(warmMs).toBeLessThan(BOUND_MS);
  }, 60000);

  it.each(['piping', 'reference'] as const)(
    'export_s3d_package of the %s route alone stays near the spec budget',
    (route) => {
      const [result, ms] = timed(() =>
        execute(doc, 'export_s3d_package', { routes: [route], force: true, forceReason: 'perf budget fixture' }),
      );
      expect(result.rejected, result.summary).toBeUndefined();
      expect(result.data).toBeDefined();
      expect(ms).toBeLessThan(BOUND_MS * 2);
      if (route === 'piping') expect((result.data as { files: unknown[] }).files.length).toBeGreaterThan(PERF_LINES);
    },
    120000,
  );
});
