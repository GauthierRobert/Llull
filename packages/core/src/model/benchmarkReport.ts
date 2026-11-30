/** Benchmark report of the solver in use (PHY-00 FR-VNV-09/11): produced by the host (`llull run_benchmarks`), never document data. */

type BenchmarkVerdict = 'pass' | 'fail' | 'warn' | 'skip' | 'error';

export interface SolverIdentity {
  readonly id: string;
  readonly version: string;
}

/** One judged case of a run: the part `check_verification` needs. */
export interface BenchmarkCaseRecord {
  readonly pack: string;
  readonly caseId: string;
  /** A / B / C / TBD: only an A-grade fail or error is a regression. */
  readonly grade: string;
  readonly verdict: BenchmarkVerdict;
  readonly code?: string;
}

export interface BenchmarkReportData {
  /** The solver the run was made with; null when the host could not identify it. */
  readonly solver: SolverIdentity | null;
  readonly rows: readonly BenchmarkCaseRecord[];
}

/** Read-only report store injected by the host (`ExecutionContext.benchmarks`); null/absent = `check_verification` adds no benchmark item. */
export interface BenchmarkReportPort {
  /** The solver this machine runs now, or null when unknown. */
  solverInUse(): SolverIdentity | null;
  /** The latest saved report, or null when none exists (or the file is not a valid report). */
  latest(): BenchmarkReportData | null;
}
