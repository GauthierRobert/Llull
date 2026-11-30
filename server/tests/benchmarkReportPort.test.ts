/** `ExecutionContext.benchmarks` over the saved `run_benchmarks` report (PHY-00 FR-VNV-09). */
import { describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { benchmarkReportPort, benchmarkReportPortIfCorpus } from '../src/fea/benchmarkReportPort';

const dir = (): string => mkdtempSync(path.join(tmpdir(), 'llull-bport-'));
const write = (file: string, text: string): string => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
};

describe('benchmarkReportPort', () => {
  it('reads the report named by LLULL_BENCHMARK_REPORT', () => {
    const file = write(
      path.join(dir(), 'r.json'),
      JSON.stringify({
        solver: { id: 'calculix', version: '2.21' },
        rows: [{ pack: 'p', caseId: 'c', grade: 'A', verdict: 'fail', extra: 1 }],
      }),
    );
    const report = benchmarkReportPort({ LLULL_BENCHMARK_REPORT: file }).latest();
    expect(report?.solver).toEqual({ id: 'calculix', version: '2.21' });
    expect(report?.rows).toEqual([{ pack: 'p', caseId: 'c', grade: 'A', verdict: 'fail' }]);
  });

  it('treats a report without a solver as unidentified', () => {
    const file = write(path.join(dir(), 'r.json'), JSON.stringify({ rows: [] }));
    expect(benchmarkReportPort({ LLULL_BENCHMARK_REPORT: file }).latest()).toEqual({ solver: null, rows: [] });
  });

  it('finds the default file under the repository (docs/physics ancestor)', () => {
    const root = dir();
    mkdirSync(path.join(root, 'docs', 'physics'), { recursive: true });
    write(path.join(root, '.cache', 'quality-physics', 'reports', 'benchmarks.json'), JSON.stringify({ rows: [] }));
    expect(benchmarkReportPort({}, root).latest()).toEqual({ solver: null, rows: [] });
  });

  it('returns null for a missing, malformed or invalid file and without a repository', () => {
    const base = dir();
    expect(benchmarkReportPort({ LLULL_BENCHMARK_REPORT: path.join(base, 'none.json') }).latest()).toBeNull();
    expect(benchmarkReportPort({ LLULL_BENCHMARK_REPORT: write(path.join(base, 'bad.json'), '{nope') }).latest()).toBeNull();
    expect(
      benchmarkReportPort({ LLULL_BENCHMARK_REPORT: write(path.join(base, 'inv.json'), '{"rows":[{"pack":1}]}') }).latest(),
    ).toBeNull();
    expect(benchmarkReportPort({}, path.parse(base).root).latest()).toBeNull();
  });

  it('keeps a code on a row and refuses an oversized file', () => {
    const base = dir();
    const file = write(
      path.join(base, 'r.json'),
      JSON.stringify({ rows: [{ pack: 'p', caseId: 'c', grade: 'A', verdict: 'error', code: 'X' }] }),
    );
    expect(benchmarkReportPort({ LLULL_BENCHMARK_REPORT: file }).latest()?.rows[0]?.code).toBe('X');
    const big = write(path.join(base, 'big.json'), `{"rows":[],"pad":"${'x'.repeat(16 * 1024 * 1024)}"}`);
    expect(benchmarkReportPort({ LLULL_BENCHMARK_REPORT: big }).latest()).toBeNull();
  });

  it('injects the port only when a corpus (docs/physics or LLULL_BENCHMARK_REPORT) is present', () => {
    const root = dir();
    expect(benchmarkReportPortIfCorpus({}, root)).toBeNull();
    mkdirSync(path.join(root, 'docs', 'physics'), { recursive: true });
    expect(benchmarkReportPortIfCorpus({}, root)).not.toBeNull();
    expect(benchmarkReportPortIfCorpus({ LLULL_BENCHMARK_REPORT: path.join(root, 'x.json') }, path.parse(root).root)).not.toBeNull();
  });

  it('identifies no solver for a missing ccx', () => {
    expect(benchmarkReportPort({ LLULL_CCX: '/nonexistent/ccx' }).solverInUse()).toBeNull();
  });
});
