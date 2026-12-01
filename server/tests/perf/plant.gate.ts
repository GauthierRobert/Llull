/** PERF1 gate, plant 11 S3D: `check_s3d_export` over every route and layer L0-L3 on 20 000 objects (TECHNICAL_SPEC 11 §9; budgets.ts `plant.s3d.*`). */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { perfPlant } from '../../../tests/unit/plant/interop/s3d/perfFixture';
import { expectWithinBudget, medianMs, reportMeasurements } from './harness';

const PARAMS = { layers: ['L0', 'L1', 'L2', 'L3'], limit: 1 } as const;
let saved = '';

beforeAll(() => {
  saved = serializeDocument(perfPlant());
}, 120_000);

afterAll(() => {
  console.warn(reportMeasurements());
});

describe('plant S3D performance budgets (PERF1)', () => {
  let doc: CadDocument;

  it('plant.s3d.check_cold: the first check of a document just loaded (CLI --doc)', () => {
    doc = deserializeDocument(saved);
    const started = performance.now();
    const result = execute(doc, 'check_s3d_export', PARAMS);
    const elapsed = performance.now() - started;
    expect(result.rejected, result.summary).toBeUndefined();
    expect((result.data as { routes: string[] }).routes).toEqual(['reference', 'steel', 'piping']);
    expectWithinBudget('plant.s3d.check_cold', elapsed);
  });

  it('plant.s3d.check: the same check again on that document (desktop backend)', async () => {
    expectWithinBudget('plant.s3d.check', await medianMs(() => execute(doc, 'check_s3d_export', PARAMS), 3));
  });
});
