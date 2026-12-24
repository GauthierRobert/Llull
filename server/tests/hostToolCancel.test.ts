/**
 * A caller that goes away (closed `POST /exchange`, CLI Ctrl-C) stops the engine it started and records nothing: CalculiX, the FE mesher, the
 * native jobs, and a tool that only finishes afterwards. `fea_solve` also reports its stages. Fake engines (POSIX scripts) stand for the binaries.
 */

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import type { FeaHost, FeaToolResult, FeaToolsPort } from '@protocol/index';
import { meshSummary } from '@cae/results/summary';
import { createFeArtifactStore, type FeArtifactStore } from '../src/fea/artifactStore';
import { caeHooks } from '../src/fea/caeHooks';
import { createCcxRunner } from '../src/fea/ccxProcess';
import { runFeaSolve } from '../src/fea/feaSolve';
import { createFeaToolsPort } from '../src/fea/transports';
import { getLiveDoc, _resetLiveDoc } from '../src/live/liveDocument';
import { runLiveExchangeTool } from '../src/live/liveExchange';
import { applyExchangeToolCall } from '@protocol/index';
import { createPythonExchangePort } from '../src/exchange/pythonExchange';
import { stoppableRun } from '../src/fea/runs';
import { runNativeTool } from '../src/native/tools';
import { setGeometryKernel } from '@core/geometry/kernel';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { X0_NODES, barDocument, barMesh } from '../../tests/unit/cae/deckFixtures';
import { mbbModel } from '../../tests/unit/cae/topology/support';

const dir = mkdtempSync(path.join(tmpdir(), 'llull-cancel-'));
let store: FeArtifactStore;
beforeAll(async () => {
  setGeometryKernel(await createManifoldKernel());
  store = createFeArtifactStore(path.join(dir, 'store'));
});
afterEach(() => vi.unstubAllEnvs());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** An engine that writes its pid and then runs for a minute. */
function sleeper(name: string): { readonly file: string; readonly pidFile: string } {
  const file = path.join(dir, name);
  const pidFile = `${file}.pid`;
  writeFileSync(file, `#!/bin/sh\necho $$ > ${pidFile}.tmp && mv ${pidFile}.tmp ${pidFile}\nexec sleep 60\n`);
  chmodSync(file, 0o755);
  return { file, pidFile };
}

const alive = (pid: number): boolean => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

/** Waits for the engine to start, aborts its caller, and returns the outcome plus whether the engine survived. */
async function abortOnceStarted<T>(pidFile: string, controller: AbortController, running: Promise<T>): Promise<T> {
  await vi.waitFor(() => expect(existsSync(pidFile)).toBe(true), { timeout: 20_000, interval: 20 });
  const pid = Number(readFileSync(pidFile, 'utf8'));
  controller.abort();
  const outcome = await running;
  await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
  return outcome;
}

function hostOf(start: CadDocument, signal: AbortSignal): FeaHost & { current(): CadDocument } {
  let doc = start;
  return {
    signal,
    current: () => doc,
    getDoc: () => doc,
    applyCommand: (name, params): FeaToolResult => {
      const result = execute(doc, name, params, { ...defaultContext(), feaArtifacts: store });
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true };
    },
  };
}

function meshedBar(): { readonly doc: CadDocument; readonly analysisId: string } {
  const bar = barDocument();
  const mesh = barMesh(bar.doc, bar.analysisId, bar.boxId, {
    [`C_${bar.constraints['x0']}`]: X0_NODES,
    [`C_${bar.constraints['nodeA']}`]: [1],
    [`C_${bar.constraints['nodeB']}`]: [3],
  });
  const host = hostOf(bar.doc, new AbortController().signal);
  const recorded = host.applyCommand('record_fe_mesh', { analysisId: bar.analysisId, summary: meshSummary(mesh, store.put(mesh)) });
  if (recorded.isError) throw new Error(recorded.summary);
  return { doc: host.current(), analysisId: bar.analysisId };
}

/** A solve registered like the port's, over the test's own artifact store. */
function runFeaSolveThroughPort(analysisId: string, host: FeaHost, ccx: string): Promise<FeaToolResult> {
  return stoppableRun('fea_solve', analysisId, host, (own) =>
    runFeaSolve(analysisId, {}, own, { store, hooks: caeHooks, ccx: createCcxRunner({ LLULL_CCX: ccx }) }),
  );
}

describe.skipIf(process.platform === 'win32')('cancelling a host tool', () => {
  it('fea_solve: aborting kills CalculiX, records nothing, and the stages were reported', async () => {
    const { doc, analysisId } = meshedBar();
    const ccx = sleeper('ccx');
    const controller = new AbortController();
    const stages: string[] = [];
    const host = { ...hostOf(doc, controller.signal), onJobEvent: (event: { stage: string }) => void stages.push(event.stage) };
    const running = runFeaSolve(analysisId, {}, host, { store, hooks: caeHooks, ccx: createCcxRunner({ LLULL_CCX: ccx.file }) });
    const result = await abortOnceStarted(ccx.pidFile, controller, running);
    expect(result).toMatchObject({ isError: true, data: { code: 'FEA_SOLVE_CANCELLED' } });
    expect(stages).toEqual(['deck', 'solving']);
  });

  it('fea_solve: aborting during the step before the deck never starts CalculiX', async () => {
    const { doc, analysisId } = meshedBar();
    const controller = new AbortController();
    const ccx = { run: vi.fn(), version: () => Promise.resolve('2.21') };
    const beforeDeck = (): Promise<string> => {
      controller.abort();
      return Promise.resolve('native mapping skipped');
    };
    const result = await runFeaSolve(analysisId, {}, hostOf(doc, controller.signal), { store, hooks: caeHooks, ccx, beforeDeck });
    expect(result).toMatchObject({ isError: true, data: { code: 'FEA_SOLVE_CANCELLED' } });
    expect(ccx.run).not.toHaveBeenCalled();
  });

  it('fea_solve: a finished solve reports deck, solving, results, and never records for a caller that left', async () => {
    const { doc, analysisId } = meshedBar();
    const controller = new AbortController();
    const stages: string[] = [];
    let recorded = 0;
    const base = hostOf(doc, controller.signal);
    const host: FeaHost = {
      ...base,
      signal: controller.signal,
      applyCommand: (name, params) => ((recorded += 1), base.applyCommand(name, params)),
      onJobEvent: (event) => {
        stages.push(event.stage);
        if (event.stage === 'results') controller.abort();
      },
    };
    const frd = readFileSync(path.join(__dirname, '..', '..', 'tests', 'unit', 'cae', 'fixtures', 'static.frd'), 'utf8');
    const ccx = {
      run: (job: string) => {
        writeFileSync(path.join(job, 'job.frd'), frd);
        return Promise.resolve({ exitCode: 0, log: '', timedOut: false });
      },
      version: () => Promise.resolve('2.21'),
    };
    const result = await runFeaSolve(analysisId, {}, host, { store, hooks: caeHooks, ccx });
    expect(stages).toEqual(['deck', 'solving', 'results']);
    expect(result).toMatchObject({ isError: true, data: { code: 'FEA_SOLVE_CANCELLED' } });
    expect(recorded).toBe(0);
  });

  it('fea_stop stops a running solve: the engine dies, the call answers FEA_SOLVE_CANCELLED and nothing is recorded', async () => {
    const { doc, analysisId } = meshedBar();
    const ccx = sleeper('ccx-stop');
    const port = createFeaToolsPort();
    const host = hostOf(doc, new AbortController().signal);
    const deps = { ...host, fea: port };
    const running = runFeaSolveThroughPort(analysisId, deps, ccx.file);
    await vi.waitFor(() => expect(existsSync(ccx.pidFile)).toBe(true), { timeout: 20_000, interval: 20 });
    const pid = Number(readFileSync(ccx.pidFile, 'utf8'));
    const stop = await applyExchangeToolCall('fea_stop', { analysisId }, deps as never);
    expect(stop).toMatchObject({ isError: false, data: { analysisId, stopped: [{ tool: 'fea_solve' }] } });
    expect(await running).toMatchObject({ isError: true, data: { code: 'FEA_SOLVE_CANCELLED' } });
    await vi.waitFor(() => expect(alive(pid)).toBe(false), { timeout: 5_000 });
    expect(host.current()).toBe(doc);
  });

  it('fea_stop with nothing running answers FEA_NOT_RUNNING', async () => {
    const port = createFeaToolsPort();
    const deps = { ...hostOf(barDocument().doc, new AbortController().signal), fea: port };
    const stop = await applyExchangeToolCall('fea_stop', { analysisId: 'nothing' }, deps as never);
    expect(stop).toMatchObject({ isError: true, data: { code: 'FEA_NOT_RUNNING', running: [] } });
  });

  it('fea_mesh: aborting kills the mesher', async () => {
    const bar = barDocument();
    const mesher = sleeper('mesher');
    const controller = new AbortController();
    const host = hostOf(bar.doc, controller.signal);
    const port = createFeaToolsPort({ ...process.env, LLULL_MESH_BIN: mesher.file });
    const result = await abortOnceStarted(mesher.pidFile, controller, port.mesh(bar.analysisId, host));
    expect(result).toMatchObject({ isError: true, data: { code: 'FEA_MESH_CANCELLED' } });
    expect(host.current()).toBe(bar.doc);
  });

  it('a native job (topology_solve): aborting kills llull-compute and records nothing', async () => {
    const model = mbbModel();
    const compute = sleeper('compute');
    vi.stubEnv('LLULL_COMPUTE', compute.file);
    const controller = new AbortController();
    const host = hostOf(model.doc, controller.signal);
    const running = runNativeTool('topology_solve', { studyId: model.studyId }, host);
    const result = await abortOnceStarted(compute.pidFile, controller, running);
    expect(result?.isError).toBe(true);
    expect(result?.changed).toBe(false);
  });

  it('import_code: aborting kills the Python bridge', async () => {
    _resetLiveDoc();
    const python = sleeper('python');
    const controller = new AbortController();
    const port = createPythonExchangePort({
      python: python.file,
      build123dPython: python.file,
      timeoutMs: 60_000,
      bridgeScript: 'bridge.py',
    });
    const running = runLiveExchangeTool(
      'import_code',
      { language: 'cadquery', code: 'result = None' },
      { port, allowCodeExecution: true },
      'cli',
      controller.signal,
    );
    expect((await abortOnceStarted(python.pidFile, controller, running))?.isError).toBe(true);
  });

  it('fea_mesh: beyond the limit a run waits, says so, and can be stopped while it waits', async () => {
    const bar = barDocument();
    const mesher = sleeper('mesher-slots');
    const port = createFeaToolsPort({ ...process.env, LLULL_MESH_BIN: mesher.file, LLULL_FEA_MAX_RUNS: '1' });
    const first = new AbortController();
    const running = port.mesh(bar.analysisId, hostOf(bar.doc, first.signal));
    await vi.waitFor(() => expect(existsSync(mesher.pidFile)).toBe(true), { timeout: 20_000, interval: 20 });
    const stages: string[] = [];
    const second = new AbortController();
    const waiting = port.mesh(bar.analysisId, {
      ...hostOf(bar.doc, second.signal),
      onJobEvent: (event: { stage: string }) => void stages.push(event.stage),
    });
    expect(stages).toEqual(['queued']);
    second.abort();
    expect(await waiting).toMatchObject({ isError: true, data: { code: 'FEA_MESH_CANCELLED' } });
    await abortOnceStarted(mesher.pidFile, first, running);
  });

  it('a tool that finishes after the caller left does not change the live document', async () => {
    _resetLiveDoc();
    const before = getLiveDoc();
    const controller = new AbortController();
    const fea = {
      solve: (_id: string, _options: unknown, host: FeaHost) => {
        controller.abort();
        return Promise.resolve(host.applyCommand('add_box', { size: [1, 1, 1] }));
      },
    } as unknown as FeaToolsPort;
    const outcome = await runLiveExchangeTool(
      'fea_solve',
      { analysisId: 'a' },
      { port: null, fea, allowCodeExecution: false },
      'cli',
      controller.signal,
    );
    expect(outcome?.isError).toBe(true);
    expect(getLiveDoc()).toBe(before);
  });
});
