/** The benchmark part of check_verification: regressions of the solver in use, from the host's report (PHY-00 FR-VNV-09). */

import type { BenchmarkReportPort } from '@core/model/benchmarkReport';
import { vnvRemediation } from './studyCodes';
import type { VerificationItem } from './verificationItems';

/** Named guard: most regression items one check lists (the rest is counted in the last message). */
const MAX_REGRESSIONS = 25;

const warning = (code: string, ids: readonly string[], message: string): VerificationItem => ({
  code,
  severity: 'warning',
  ids,
  message,
  remediation: vnvRemediation(code),
});

/**
 * @affects nothing — pure item builder
 * @invariant no port -> no item; no report -> VNV_BENCHMARK_MISSING; a report of an unidentified solver, or of another solver id / version than the one in use (when known) -> VNV_BENCHMARK_STALE
 *   and no regression judged; else one VNV_BENCHMARK_REGRESSION (fail) per A-grade case whose verdict is fail or error
 * @failure none
 */
export function benchmarkItems(port: BenchmarkReportPort | null, analysisId: string): VerificationItem[] {
  if (port === null) return [];
  const report = port.latest();
  if (report === null)
    return [
      warning('VNV_BENCHMARK_MISSING', [analysisId], 'no benchmark report of the solver in use: the solver was not regression-checked'),
    ];
  const inUse = port.solverInUse();
  if (report.solver === null || (inUse !== null && (report.solver.id !== inUse.id || report.solver.version !== inUse.version))) {
    const made = report.solver === null ? 'an unidentified solver' : `${report.solver.id} ${report.solver.version}`;
    return [
      warning(
        'VNV_BENCHMARK_STALE',
        [analysisId],
        `the benchmark report was made with ${made}, the solver in use is ${inUse === null ? 'unknown' : `${inUse.id} ${inUse.version}`}`,
      ),
    ];
  }
  const regressions = report.rows.filter((row) => row.grade === 'A' && (row.verdict === 'fail' || row.verdict === 'error'));
  return regressions
    .slice(0, MAX_REGRESSIONS)
    .map((row, index, listed) => ({
      code: 'VNV_BENCHMARK_REGRESSION',
      severity: 'fail',
      ids: [analysisId],
      benchmark: { pack: row.pack, caseId: row.caseId, verdict: row.verdict, ...(row.code !== undefined ? { code: row.code } : {}) },
      message:
        `benchmark ${row.pack}/${row.caseId} ${row.verdict === 'error' ? 'errored' : 'failed'}${row.code !== undefined ? ` (${row.code})` : ''}` +
        (index === listed.length - 1 && regressions.length > listed.length
          ? `; ${regressions.length - listed.length} more regression(s) not listed`
          : ''),
      remediation: vnvRemediation('VNV_BENCHMARK_REGRESSION'),
    }));
}
