/**
 * Vitest config for the performance gate (server/tests/perf/*.gate.ts; docs/decisions/PERF1-performance-budgets.md): `npm run perf`.
 * Separate from vitest.config.mts: one worker, no parallel files, so a measurement never shares the CPU with another suite.
 */
import { defineConfig } from 'vitest/config';
import base from './vitest.config.mts';

export default defineConfig({
  ...base,
  test: {
    ...base.test,
    include: ['tests/perf/**/*.gate.ts'],
    testTimeout: 600_000,
    hookTimeout: 600_000,
    maxWorkers: 1,
    // The table of measurements is the point of the run: show it for passing files too.
    silent: false,
    fileParallelism: false,
    // The workers expose gc() (the plant-scale gate measures the heap a loaded document holds); LLULL_PERF_HEAP_MB raises the worker heap (10^6 objects).
    // LLULL_PERF_SEMI_MB sets the young generation (a larger one cuts promotion and old-generation collections on a multi-GB heap: 10^6 objects run 25 to 35 % faster at 128).
    execArgv: [
      ...(process.env['LLULL_PERF_HEAP_MB'] === undefined ? [] : [`--max-old-space-size=${process.env['LLULL_PERF_HEAP_MB']}`]),
      ...(process.env['LLULL_PERF_SEMI_MB'] === undefined ? [] : [`--max-semi-space-size=${process.env['LLULL_PERF_SEMI_MB']}`]),
      '--expose-gc',
    ],
  },
});
