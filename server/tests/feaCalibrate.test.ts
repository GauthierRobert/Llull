/**
 * am_calibrate_inherent_strain host loop (PHY-16 PRC-b) with a FAKE solve: the fake plays fea_solve by recording, in the private copy, a results artifact whose
 * probe reading follows a chosen response of the strain (linear, mildly nonlinear), so the loop, the stop rule, the refusals and the "live document untouched" law
 * are proven without CalculiX. The real CalculiX run at the end needs no Netgen (the mesh is hand-built); only `fea_mesh` of a real part (feaAmBuild.test.ts) does.
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { analysisInputHash } from '@cae/hash/inputHash';
import { parseFrd } from '@cae/results/frdReader';
import { meshSummary, resultsSummary } from '@cae/results/summary';
import { amBar, amFrd, amMesh, must } from '../../tests/unit/cae/process/support';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { levelHost } from '../src/fea/feaConvergence';
import { runFeaSolve } from '../src/fea/feaSolve';
import { HAS_CCX } from './feaTestSupport';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { runAmCalibration, type FeaCalibrateDeps } from '../src/fea/feaCalibrate';

let directory = '';
let store: FeArtifactStore;
let doc: CadDocument;
let analysisId = '';
let probeId = '';

beforeAll(() => {
  directory = mkdtempSync(path.join(tmpdir(), 'llull-calibrate-'));
  store = createFeArtifactStore(directory);
  const bar = amBar({ release: true });
  const probed = must(bar.doc, 'add_result_probe', { analysisId: bar.analysisId, name: 'tip', point: [4, 1, 0], quantity: 'u_z' });
  analysisId = bar.analysisId;
  probeId = probed.affected[0] ?? '';
  const mesh = amMesh(bar, probed.doc);
  const meshHash = store.put(mesh);
  const ctx = { ...defaultContext(), feaArtifacts: store };
  doc = must(probed.doc, 'record_fe_mesh', { analysisId, summary: meshSummary(mesh, meshHash) }, ctx).doc;
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));

const fail = (code: string): FeaToolResult => ({ summary: `fea_solve ${code}: fake`, affected: [], isError: true, data: { code } });

interface Run {
  readonly result: FeaToolResult;
  readonly solves: number[];
  readonly liveCommands: string[];
}

/** The loop over a fake solve: `response(exx)` is the u_z of every node in the build and the release phase (mm); `record` false = the fake writes nothing. */
async function run(
  response: (exx: number) => number,
  params: Record<string, unknown>,
  options: { solve?: FeaCalibrateDeps['solve']; signal?: AbortSignal; frd?: (text: string) => string } = {},
): Promise<Run> {
  const solves: number[] = [];
  const liveCommands: string[] = [];
  const host: FeaHost = {
    getDoc: () => doc,
    applyCommand: (name) => {
      liveCommands.push(name);
      return fail('LIVE_TOUCHED');
    },
    ...(options.signal !== undefined ? { signal: options.signal } : {}),
  };
  const solve: FeaCalibrateDeps['solve'] = async (id, _options, copy) => {
    const current = copy.getDoc();
    const exx = current.analysis?.cases[id]?.am?.inherentStrain?.exx ?? Number.NaN;
    solves.push(exx);
    const mesh = store.get(current.analysis?.cases[id]?.meshSummary?.meshHash ?? '');
    if (mesh?.kind !== 'fe_mesh') return fail('FEA_MESH_MISSING');
    const uz = response(exx);
    const results: FeResultsArtifact = {
      kind: 'fe_results',
      meshHash: current.analysis?.cases[id]?.meshSummary?.meshHash ?? '',
      inputHash: analysisInputHash(current, id, 'full'),
      solver: 'CalculiX',
      solverVersion: '2.21',
      steps: parseFrd(
        (options.frd ?? ((text: string) => text))(
          amFrd(mesh, [
            { step: 7, time: 7, szz: 100, uz },
            { step: 8, time: 8, szz: 50, uz },
          ]),
        ),
      ),
    };
    const hash = store.put(results);
    return copy.applyCommand('record_fea_results', { analysisId: id, summary: resultsSummary(current, id, mesh, results, hash) });
  };
  const result = await runAmCalibration(analysisId, { params }, host, { store, solve: options.solve ?? solve });
  return { result, solves, liveCommands };
}

const input = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  measured: { probe: probeId, value: 20, unit: 'um', source: 'coupon C-1, CMM' },
  fit: 'scalar',
  bounds: { min: -0.01, max: 0.01 },
  ratios: { exx: 1, eyy: 0, ezz: 0 },
  ...extra,
});
interface CalibrationData {
  readonly code: string;
  readonly iterations: number;
  readonly fitted: { readonly exx: number };
  readonly residual: { readonly relative: number };
  readonly history: readonly unknown[];
  readonly store: unknown;
}
const dataOf = (result: FeaToolResult): CalibrationData => (result.data ?? {}) as CalibrationData;

describe('am_calibrate_inherent_strain host loop (fake solve)', () => {
  it('a linear response is fitted in two solves, reported with residual / history / flags, and nothing is stored', async () => {
    const before = JSON.stringify(doc);
    const { result, solves, liveCommands } = await run((exx) => -8 * exx, input());
    expect(result.isError, result.summary).toBe(false);
    expect(solves).toHaveLength(2);
    expect(solves[0]).toBe(0.005);
    expect(solves[1]).toBeCloseTo(-0.0025, 12);
    expect(dataOf(result)).toMatchObject({ action: 'done', iterations: 2, unverified: true, reviewRequired: true, documentChanged: false });
    expect(dataOf(result).fitted.exx).toBeCloseTo(-0.0025, 10);
    expect(dataOf(result).history).toHaveLength(2);
    expect(Math.abs(dataOf(result).residual.relative)).toBeLessThan(1e-3);
    expect(dataOf(result).store).toMatchObject({ command: 'set_inherent_strain', params: { calibrated: true } });
    expect(result.summary).toContain('am_calibrate_inherent_strain:');
    expect(liveCommands).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
    expect(doc.analysis?.cases[analysisId]?.am?.inherentStrain?.calibrated).toBe(true); // the case keeps its own strain
    expect(doc.analysis?.cases[analysisId]?.am?.inherentStrain?.exx).toBe(-0.002);
  });

  it('a mildly nonlinear response stops on the tolerance within 4 solves', async () => {
    const { result, solves } = await run((exx) => -8 * exx + 100 * exx * exx, input());
    expect(result.isError, result.summary).toBe(false);
    expect(solves.length).toBeGreaterThanOrEqual(2);
    expect(solves.length).toBeLessThanOrEqual(4);
    expect(dataOf(result).residual.relative).toBeLessThanOrEqual(1e-3);
  });

  it('a root beyond the bounds solves once at the bound, then refuses with PRC_CALIBRATION_OUT_OF_BOUNDS', async () => {
    const { result, solves } = await run((exx) => -8 * exx, input({ measured: { probe: probeId, value: 5, unit: 'mm', source: 's' } }));
    expect(result.isError).toBe(true);
    expect(dataOf(result).code).toBe('PRC_CALIBRATION_OUT_OF_BOUNDS');
    expect(solves).toEqual([0.005, -0.01]);
  });

  it('a non-monotone response asks no scale twice: 3 solves, then PRC_CALIBRATION_NOT_CONVERGED', async () => {
    const table = new Map([
      [0.005, 0.4],
      [0.01, 1.2],
      [0.00875, 1.5],
    ]);
    const { result, solves } = await run(
      (exx) => table.get(Number(exx.toPrecision(6))) ?? Number.NaN,
      input({ measured: { probe: probeId, value: 1, unit: 'mm', source: 's' } }),
    );
    expect(solves).toEqual([0.005, 0.01, 0.00875]);
    expect(dataOf(result).code).toBe('PRC_CALIBRATION_NOT_CONVERGED');
    expect(result.summary).toContain('non-monotone');
  });

  it('refuses orthotropic_xy before any solve', async () => {
    const { result, solves } = await run((exx) => -8 * exx, input({ fit: 'orthotropic_xy' }));
    expect(dataOf(result).code).toBe('PRC_CALIBRATION_UNDERDETERMINED');
    expect(solves).toEqual([]);
  });

  it('refuses a probe that does not respond and a response that never converges (solve cap)', async () => {
    const flat = await run(() => 0, input());
    expect(dataOf(flat.result).code).toBe('PRC_CALIBRATION_NO_SENSITIVITY');
    const wobble = await run((exx) => -8 * exx * (1 + 0.5 * Math.sin(1e4 * exx)), input({ tolerance: 1e-9 }));
    expect(dataOf(wobble.result).code).toBe('PRC_CALIBRATION_NOT_CONVERGED');
    expect(wobble.solves.length).toBeLessThanOrEqual(6);
  });

  it('reports a failed solve with its own code, a solve that records nothing, and a cancelled run', async () => {
    const failed = await run(() => 0, input(), { solve: () => Promise.resolve(fail('FEA_SOLVER_FAILED')) });
    expect(dataOf(failed.result).code).toBe('FEA_SOLVER_FAILED');
    expect(failed.result.summary).toContain('solve 1 failed');
    const silent = await run(() => 0, input(), { solve: () => Promise.resolve({ summary: 'ok', affected: [], isError: false }) });
    expect(dataOf(silent.result).code).toBe('PRC_RESULTS_MISSING');
    const controller = new AbortController();
    controller.abort();
    const cancelled = await run((exx) => -8 * exx, input(), { signal: controller.signal });
    expect(dataOf(cancelled.result).code).toBe('PRC_CALIBRATION_CANCELLED');
    expect(cancelled.solves).toEqual([]);
  });

  it('names a probe whose node has no reading in the phase, and keeps the code of a refused set_inherent_strain', async () => {
    const dropProbeNode = (text: string): string => {
      let inDisp = false;
      return text
        .split('\n')
        .filter((line) => {
          if (line.startsWith(' -4  ')) inDisp = line.includes('DISP');
          return !(inDisp && line.startsWith(' -1') && Number(line.slice(3, 13)) === 30);
        })
        .join('\n');
    };
    const silent = await run((exx) => -8 * exx, input(), { frd: dropProbeNode });
    expect(dataOf(silent.result).code).toBe('PRC_RESULTS_MISSING');
    expect(silent.result.summary).toContain('has no reading in phase');
    const copy = levelHost(doc, store, { getDoc: () => doc, applyCommand: () => fail('LIVE_TOUCHED') });
    const refused = copy.applyCommand('set_inherent_strain', { analysisId, exx: 0.5, eyy: 0, ezz: 0, source: 's', calibrated: false });
    expect(refused.isError).toBe(true);
    expect(dataOf(refused).code).toBe('PRC_INHERENT_STRAIN_INVALID');
  });

  it('is cancelled when the caller aborts during a solve', async () => {
    const controller = new AbortController();
    const aborting: FeaCalibrateDeps['solve'] = () => {
      controller.abort();
      return Promise.resolve(fail('FEA_SOLVER_FAILED'));
    };
    const { result } = await run(() => 0, input(), { solve: aborting, signal: controller.signal });
    expect(dataOf(result).code).toBe('PRC_CALIBRATION_CANCELLED');
  });

  it('answers a bad input with the plugin command refusal (bad probe) and an unknown case', async () => {
    const bad = await run((exx) => -8 * exx, input({ measured: { probe: 'nope', value: 1, unit: 'mm', source: 's' } }));
    expect(dataOf(bad.result).code).toBe('PRC_CALIBRATION_INPUT_INVALID');
    expect(bad.solves).toEqual([]);
    expect(execute(doc, 'am_calibration_step', { analysisId: 'nope', ...input() }).rejected).toBe(true);
  });
});

/**
 * Real CalculiX 2.21 on the hand-built tet bar of the PRC unit fixtures (no Netgen: the mesh is given, only fea_mesh needs it): a "measurement" is the tip
 * reading of a solve at the true strain exx = TRUTH, and the loop must recover TRUTH from that number alone. Needs ccx; skipped without it.
 */
describe.skipIf(!HAS_CCX)('am_calibrate_inherent_strain with the real fea_solve (CalculiX)', () => {
  const TRUTH = -0.002;
  const realSolve: FeaCalibrateDeps['solve'] = (id, options, copy) =>
    runFeaSolve(id, { ...options, timeoutS: 120 }, copy, { store, hooks: caeHooks, ccx: createCcxRunner(process.env) });

  it('recovers the strain of a coupon from its own tip distortion', async () => {
    const truthCopy = levelHost(doc, store, { getDoc: () => doc, applyCommand: () => fail('LIVE_TOUCHED') });
    const set = truthCopy.applyCommand('set_inherent_strain', {
      analysisId,
      exx: TRUTH,
      eyy: 0,
      ezz: 0,
      source: 'truth',
      calibrated: true,
    });
    expect(set.isError, set.summary).toBe(false);
    const solved = await realSolve(analysisId, {}, truthCopy);
    expect(solved.isError, solved.summary).toBe(false);
    const report = execute(truthCopy.getDoc(), 'process_report', { analysisId }, { ...defaultContext(), feaArtifacts: store });
    const phases = (report.data as { phases: { name: string; probes: { probeId: string; value: number }[] }[] }).phases;
    const measured =
      phases.find((phase) => phase.name === 'cut_plate')?.probes.find((probe) => probe.probeId === probeId)?.value ?? Number.NaN;
    expect(Number.isFinite(measured) && measured !== 0).toBe(true);
    process.stderr.write(`calibration truth: exx ${TRUTH} -> tip u_z ${measured} mm after the release\n`);

    const { result } = await run(() => 0, input({ measured: { probe: probeId, value: measured, unit: 'mm', source: 'real ccx' } }), {
      solve: realSolve,
    });
    expect(result.isError, result.summary).toBe(false);
    process.stderr.write(`calibration fitted exx ${String(dataOf(result).fitted.exx)} in ${String(dataOf(result).iterations)} solve(s)\n`);
    expect(dataOf(result).fitted.exx).toBeCloseTo(TRUTH, 5);
    expect(dataOf(result).iterations).toBeLessThanOrEqual(3);
  }, 300_000);
});
