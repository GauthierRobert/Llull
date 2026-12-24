/**
 * PERF1 gate, gap 12 S3P-PRJ-09: a plant-scale document end to end (S3P TECHNICAL_SPEC §9, §13): load, `todo_list`, `run_interference_check`, `export_ifc` and, with 200 volume
 * drawings, `refresh_drawings`. Budgets (budgets.ts `plant.scale.*`) are for the 100 000-object document; `LLULL_SCALE_OBJECTS=1000000` measures the same paths on a million
 * objects and only reports (the numbers are recorded in §13).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { exportFilePort } from '../../src/exchange/exportFiles';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { CadDocument } from '@core/model/types';
import { MEMORY_BUDGETS, type BudgetId } from './budgets';
import { expectWithinBudget, reportMeasurements } from './harness';
import { SCALE_VOLUMES, scalePlant, scalePlantWithDrawings } from './plantScaleFixture';

const OBJECTS = Number(process.env['LLULL_SCALE_OBJECTS'] ?? 100_000);
const GATED = OBJECTS === 100_000;
let saved = '';
let savedWithDrawings = '';

const within = (id: BudgetId, milliseconds: number): void => {
  if (GATED) expectWithinBudget(id, milliseconds);
  else console.warn(`[scale ${OBJECTS}] ${id}: ${Math.round(milliseconds)} ms (not gated)`);
};

const timed = <T>(run: () => T): { value: T; ms: number } => {
  const started = performance.now();
  const value = run();
  return { value, ms: performance.now() - started };
};

beforeAll(() => {
  saved = serializeDocument(scalePlant(OBJECTS));
  savedWithDrawings = process.env['LLULL_SCALE_DRAWINGS'] === '0' ? '' : serializeDocument(scalePlantWithDrawings(OBJECTS));
}, 3_600_000);

afterAll(() => {
  console.warn(reportMeasurements());
});

describe(`plant scale performance budgets (PERF1), ${OBJECTS} objects`, () => {
  let doc: CadDocument;

  it('plant.scale.load: deserializeDocument of the saved plant (derives every display body)', () => {
    const collect = (globalThis as { gc?: () => void }).gc;
    collect?.();
    const before = process.memoryUsage().heapUsed;
    const { value, ms } = timed(() => deserializeDocument(saved));
    doc = value;
    within('plant.scale.load', ms);
    if (collect !== undefined) {
      collect();
      const mib = (process.memoryUsage().heapUsed - before) / 1048576;
      console.warn(
        `[scale ${OBJECTS}] loaded plant holds ${mib.toFixed(0)} MiB = ${((mib * 1048576) / OBJECTS).toFixed(0)} bytes / object`,
      );
      if (GATED) expect(mib, 'plant.scale.heap100k').toBeLessThanOrEqual(MEMORY_BUDGETS['plant.scale.heap100k'].budgetMiB);
    }
  });

  it('plant.scale.todo_list: todo_list on the loaded plant, cold', () => {
    const { value, ms } = timed(() => execute(doc, 'todo_list', {}));
    expect(value.rejected, value.summary).toBeUndefined();
    within('plant.scale.todo_list', ms);
  });

  it('plant.scale.interference: run_interference_check on the loaded plant (BVH broad phase, zone and slab scans)', () => {
    const { value, ms } = timed(() => execute(doc, 'run_interference_check', {}));
    expect(value.rejected, value.summary).toBeUndefined();
    within('plant.scale.interference', ms);
  });

  it('plant.scale.export_ifc: export_ifc of every building element', () => {
    const { value, ms } = timed(() => execute(doc, 'export_ifc', {}, { ...defaultContext(), exportFiles: exportFilePort() }));
    expect(value.rejected, value.summary).toBeUndefined();
    expect(value.summary).toContain(`${OBJECTS} building element(s)`);
    within('plant.scale.export_ifc', ms);
  });

  it.skipIf(process.env['LLULL_SCALE_DRAWINGS'] === '0')(
    'plant.scale.refresh_drawings and todo_list with 200 volume drawings, cold',
    () => {
      const loaded = deserializeDocument(savedWithDrawings);
      const refreshed = timed(() => execute(loaded, 'refresh_drawings', {}));
      expect(refreshed.value.data).toMatchObject({ checked: SCALE_VOLUMES, outOfDate: [] });
      within('plant.scale.refresh_drawings', refreshed.ms);
      const again = deserializeDocument(savedWithDrawings);
      const todo = timed(() => execute(again, 'todo_list', {}));
      expect(todo.value.rejected, todo.value.summary).toBeUndefined();
      within('plant.scale.todo_list_drawings', todo.ms);
    },
  );
});
