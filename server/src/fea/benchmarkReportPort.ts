/** `ExecutionContext.benchmarks`: the latest `llull run_benchmarks --save` report on this machine, read back as the part `check_verification` needs. */

import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import type { BenchmarkReportData, BenchmarkReportPort } from '@core/model/benchmarkReport';
import { calculixIdentity } from './solverIdentity';

const reportSchema = z.object({
  solver: z.object({ id: z.string(), version: z.string() }).nullable().optional(),
  rows: z.array(
    z.object({
      pack: z.string(),
      caseId: z.string(),
      grade: z.string(),
      verdict: z.enum(['pass', 'fail', 'warn', 'skip', 'error']),
      code: z.string().optional(),
    }),
  ),
});

/** LLULL_BENCHMARK_REPORT = the saved report; default `<repo>/.cache/quality-physics/reports/benchmarks.json` (the file `npm run quality:physics` writes). */
function reportFile(env: NodeJS.ProcessEnv, start: string): string | null {
  const configured = env['LLULL_BENCHMARK_REPORT'];
  if (configured !== undefined && configured !== '') return path.resolve(configured);
  for (let dir = path.resolve(start); ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, 'docs', 'physics'))) return path.join(dir, '.cache', 'quality-physics', 'reports', 'benchmarks.json');
    if (path.dirname(dir) === dir) return null;
  }
}

export function benchmarkReportPort(env: NodeJS.ProcessEnv = process.env, cwd: string = process.cwd()): BenchmarkReportPort {
  return {
    solverInUse: () => calculixIdentity(env),
    latest: (): BenchmarkReportData | null => {
      const file = reportFile(env, cwd);
      if (file === null || !fs.existsSync(file)) return null;
      try {
        const parsed = reportSchema.safeParse(JSON.parse(fs.readFileSync(file, 'utf8')));
        return parsed.success
          ? {
              solver: parsed.data.solver ?? null,
              rows: parsed.data.rows.map(({ code, ...row }) => (code === undefined ? row : { ...row, code })),
            }
          : null;
      } catch {
        return null;
      }
    },
  };
}
