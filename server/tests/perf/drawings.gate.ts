/** PERF1 gate, gap 12 S3P-M7: `refresh_drawings` on 200 drawings, content hash only (S3P TECHNICAL_SPEC §9; budgets.ts `plant.drawings.refresh200`). */
import { beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { apply } from '../../../tests/helpers/commandAssertions';
import { styled } from '../../../tests/unit/systems/drawings/fixtures';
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
});
