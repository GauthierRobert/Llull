/** PERF1 gate, gap 12 S3P-M7: `refresh_drawings` on 200 drawings, content hash only (S3P TECHNICAL_SPEC §9; budgets.ts `plant.drawings.refresh200`). */
import { beforeAll, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { HiddenLinePort } from '@core/geometry/drawingTracePort';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { apply } from '../../../tests/helpers/commandAssertions';
import { styled } from '../../../tests/unit/systems/drawings/fixtures';
import { vesselRack } from '../../../tests/unit/systems/drawings/vesselRack';
import { createHiddenLinePort } from '../../src/native/hiddenLinePort';
import { nativeBinaryPath } from '../../src/native/nativeBinary';
import type { BudgetId } from './budgets';
import { expectWithinBudget, medianMs } from './harness';

let doc: CadDocument;

beforeAll(() => {
  doc = styled();
  for (let index = 0; index < 200; index += 1)
    doc = apply(doc, 'define_space', {
      name: `VOL-${index}`,
      kind: 'drawing_volume',
      box: { min: [index * 100, -1000, 0], max: [index * 100 + 5000, 5000, 6000] },
    });
  doc = apply(doc, 'create_volume_drawings', {
    volume: Array.from({ length: 200 }, (_, index) => `VOL-${index}`),
    viewStyle: 'equip',
    paper: 'A3',
  });
}, 300_000);

describe('drawings performance budgets (PERF1)', () => {
  it('plant.drawings.refresh200: refresh_drawings of 200 drawings, cold (document just loaded: no cached tessellation or digests) and warm', async () => {
    const loaded = deserializeDocument(serializeDocument(doc));
    const started = performance.now();
    const result = execute(loaded, 'refresh_drawings', {});
    const cold = performance.now() - started;
    expect(result.data).toMatchObject({ checked: 200, outOfDate: [] });
    expectWithinBudget('plant.drawings.refresh200', cold);
    expectWithinBudget('plant.drawings.refresh200', await medianMs(() => execute(loaded, 'refresh_drawings', {}), 3));
  });

  const heavy = (tracer: HiddenLinePort | null, create: BudgetId, exportId: BudgetId): void => {
    const doc = vesselRack(5);
    const ctx = { ...defaultContext(), hiddenLines: tracer };
    const started = performance.now();
    const made = execute(
      doc,
      'create_volume_drawings',
      { volume: 'ALL', viewStyle: 'heavy', views: ['plan', { view: 'elevation', direction: 'south' }], paper: 'A0' },
      ctx,
    );
    const created = performance.now() - started;
    expect(made.rejected, made.summary).toBeUndefined();
    const exportStart = performance.now();
    const out = execute(made.document, 'export_volume_drawing', { drawingId: made.affected[0] }, ctx);
    const exported = performance.now() - exportStart;
    expect((out.data as { matchesRecord: boolean }).matchesRecord).toBe(true);
    expectWithinBudget(create, created);
    expectWithinBudget(exportId, exported);
  };

  it('plant.drawings.create_heavy_ts / export_heavy_ts: 25 vessels and a piped rack, plan + elevation, TypeScript trace', () => {
    heavy(null, 'plant.drawings.create_heavy_ts', 'plant.drawings.export_heavy_ts');
  }, 300_000);

  const binary = nativeBinaryPath('llull-compute');
  it.skipIf(binary === null)(
    'plant.drawings.create_heavy / export_heavy: the same sheet, native trace',
    () => {
      heavy(createHiddenLinePort(binary as string), 'plant.drawings.create_heavy', 'plant.drawings.export_heavy');
    },
    300_000,
  );
});
