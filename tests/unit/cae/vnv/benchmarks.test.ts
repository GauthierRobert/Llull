/** check_verification x benchmark report (PHY-00 FR-VNV-09): regressions of the solver in use, from the host port; no port = no item. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { BenchmarkCaseRecord, BenchmarkReportData, SolverIdentity } from '@core/model/benchmarkReport';
import { studyBar } from './studyFixtures';

type Item = { code: string; severity: string; ids: string[]; message: string };
const CCX: SolverIdentity = { id: 'calculix', version: '2.21' };
const row = (caseId: string, verdict: BenchmarkCaseRecord['verdict'], grade = 'A'): BenchmarkCaseRecord => ({
  pack: '05-fea',
  caseId,
  grade,
  verdict,
});

function run(report: BenchmarkReportData | null, inUse: SolverIdentity | null = CCX, withPort = true): { status: string; items: Item[] } {
  const bar = studyBar();
  const ctx = withPort ? { ...bar.ctx, benchmarks: { solverInUse: () => inUse, latest: () => report } } : bar.ctx;
  const result = execute(bar.doc, 'check_verification', { analysisId: bar.analysisId }, ctx);
  return result.data as { status: string; items: Item[] };
}
const benchmark = (items: Item[]): Item[] => items.filter((item) => item.code.startsWith('VNV_BENCHMARK'));

describe('check_verification benchmark items', () => {
  it('fails with one VNV_BENCHMARK_REGRESSION per A-grade fail or error, ignoring pass / B-grade / skip', () => {
    const data = run({
      solver: CCX,
      rows: [row('A-1', 'fail'), row('A-2', 'error'), row('A-3', 'pass'), row('B-1', 'fail', 'B'), row('A-4', 'skip')],
    });
    const found = benchmark(data.items);
    expect(found.map((item) => item.ids[1])).toEqual(['05-fea/A-1', '05-fea/A-2']);
    expect(found.every((item) => item.severity === 'fail')).toBe(true);
    expect(found[1]?.message).toContain('errored');
    expect(data.status).toBe('fail');
  });

  it('adds no item for a clean report of the solver in use', () => {
    expect(benchmark(run({ solver: CCX, rows: [row('A-1', 'pass')] }).items)).toEqual([]);
  });

  it('warns VNV_BENCHMARK_MISSING when the port holds no report', () => {
    const found = benchmark(run(null).items);
    expect(found.map((item) => [item.code, item.severity])).toEqual([['VNV_BENCHMARK_MISSING', 'warning']]);
  });

  it('warns VNV_BENCHMARK_STALE (and judges no regression) for another solver version or an unidentified one', () => {
    const other = benchmark(run({ solver: { id: 'calculix', version: '2.20' }, rows: [row('A-1', 'fail')] }).items);
    expect(other.map((item) => item.code)).toEqual(['VNV_BENCHMARK_STALE']);
    expect(other[0]?.message).toContain('calculix 2.20');
    const unknown = benchmark(run({ solver: null, rows: [row('A-1', 'fail')] }).items);
    expect(unknown[0]?.message).toContain('unidentified');
  });

  it('still judges the rows when the solver in use is unknown', () => {
    expect(benchmark(run({ solver: null, rows: [row('A-1', 'fail')] }, null).items).map((item) => item.code)).toEqual([
      'VNV_BENCHMARK_REGRESSION',
    ]);
  });

  it('caps the listed regressions and counts the rest', () => {
    const rows = Array.from({ length: 30 }, (_, index) => row(`A-${index}`, 'fail'));
    const found = benchmark(run({ solver: CCX, rows }).items);
    expect(found).toHaveLength(25);
    expect(found[24]?.message).toContain('5 more regression(s)');
  });

  it('behaves as before without a port', () => {
    expect(benchmark(run(null, CCX, false).items)).toEqual([]);
  });
});
