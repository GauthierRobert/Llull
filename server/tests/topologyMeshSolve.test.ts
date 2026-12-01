/**
 * topology_solve of a mesh study (TOP-U U2): the job folder of the as-built mesh contract with an injected fake runner (no binary), the refusals and
 * the resume files, and - skipped with a logged reason when `llull-compute` is not built - the real native job end to end on a small synthetic mesh.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeTopologyMeshArtifact } from '@core/model/topology';
import type { CadDocument } from '@core/model/types';
import type { FeaHost } from '@protocol/index';
import { createFeArtifactStore, type FeArtifactCache } from '../src/fea/artifactStore';
import { createComputeRunner, type ComputeRunner, type JobRun } from '../src/native/computeJob';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { runTopologySolve } from '../src/native/topologySolve';
import { meshStudyModel, meshStudyOf } from '../../tests/unit/cae/topology/meshSupport';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
if (BINARY === null)
  console.warn('topologyMeshSolve: llull-compute not built (cargo build --release -p llull-compute in solver/): native test skipped');
const native = it.skipIf(requireTool('native:llull-compute', BINARY !== null));

type Model = ReturnType<typeof meshStudyModel>;

let dir = '';
let store: FeArtifactCache;
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'llull-topology-mesh-'));
  store = createFeArtifactStore(dir);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** The model with its mesh in the server's store (same content hash as the test store's). */
function stored(model: Model): Model {
  expect(store.put(model.mesh)).toBe(model.meshHash);
  return model;
}

function hostOf(model: Model): FeaHost & { current(): CadDocument } {
  let doc = model.doc;
  return {
    current: () => doc,
    getDoc: () => doc,
    applyCommand: (name, params) => {
      const result = execute(doc, name, params, { ...defaultContext(), feaArtifacts: store });
      if (result.rejected !== true) doc = result.document;
      return { summary: result.summary, affected: result.affected, isError: result.rejected === true, data: result.data };
    },
  };
}

interface Call {
  readonly files: Readonly<Record<string, Buffer>>;
}

/** A runner whose `topopt` records the job folder and writes `xPhys.f32` (every element 0.75), `design.f64` and `result.json`. */
function fakeRunner(
  options: { readonly status?: 'converged' | 'max_iterations' | 'checkpoint'; readonly fail?: { code: string; message: string } } = {},
): ComputeRunner & { readonly calls: Call[] } {
  const calls: Call[] = [];
  return {
    binary: '/fake/llull-compute',
    calls,
    version: () => Promise.resolve('9.9.9'),
    run(_args, folder) {
      const files = Object.fromEntries(readdirSync(folder).map((name) => [name, readFileSync(path.join(folder, name))]));
      calls.push({ files });
      if (options.fail !== undefined)
        return Promise.resolve<JobRun>({ ok: false, outputs: [], ...options.fail, warnings: [], log: 'solver log tail', elapsedMs: 1 });
      const job = JSON.parse(files['job.json']?.toString() ?? '{}') as { mesh: { elementType: string } };
      const per = job.mesh.elementType === 'C3D10' ? 10 : 4;
      const elements = (files['elements.u32']?.length ?? 0) / (4 * per);
      const field = Buffer.alloc(4 * elements);
      for (let i = 0; i < elements; i += 1) field.writeFloatLE(0.75, 4 * i);
      const result = Buffer.from(
        JSON.stringify({
          version: '1',
          discretization: 'mesh',
          status: options.status ?? 'converged',
          iterations: 3,
          compliance: 5,
          perLoadCase: { LC1: 5 },
          history: [1, 2, 3].map((it) => ({ it, compliance: 10 - it, volume: 0.5, change: 0.1 })),
          device: 'cpu',
          deterministic: true,
          optimizer: 'oc',
          constraints: [{ name: 'volume', value: 0.5, limit: 0.5, satisfied: true }],
          solver: { kind: 'jacobi', tolerance: 1e-8, pcgIterations: 40 },
          warnings: [
            { code: 'TOP_SOLVER_FALLBACK', message: 'AMG setup failed: fell back to Jacobi' },
            { code: 'TOP_LOAD_ON_FIXED_DOF', message: 'transient' },
          ],
        }),
      );
      const outputs: Record<string, Buffer> = {
        'xPhys.f32': field,
        'design.f64': Buffer.from(new Float64Array(elements).fill(0.5).buffer),
        'displacements.f64': Buffer.from(new Float64Array(3 * 36).buffer),
        'result.json': result,
      };
      for (const [name, bytes] of Object.entries(outputs)) writeFileSync(path.join(folder, name), bytes);
      return Promise.resolve<JobRun>({
        ok: true,
        outputs: Object.entries(outputs).map(([name, bytes]) => ({ path: name, sha256: createHash('sha256').update(bytes).digest('hex') })),
        warnings: [{ code: 'TOP_LOAD_ON_FIXED_DOF', message: 'fake' }],
        log: '',
        elapsedMs: 7,
      });
    },
  };
}

describe('topology_solve of a mesh study with a fake runner', () => {
  it('writes the as-built job contract and records the element field', async () => {
    const model = stored(meshStudyModel());
    const host = hostOf(model);
    const runner = fakeRunner();
    const result = await runTopologySolve(model.studyId, { timeoutS: 60 }, host, { store, runner });
    expect(result.isError, result.summary).toBe(false);
    const files = runner.calls[0]?.files ?? {};
    expect(Object.keys(files).sort()).toEqual(['design_mask.u8', 'elements.u32', 'fixed.u8', 'job.json', 'nodes.f64']);
    expect(files['nodes.f64']?.length).toBe(8 * 3 * 36);
    expect(files['elements.u32']?.length).toBe(4 * 4 * 48);
    expect(files['design_mask.u8']?.length).toBe(48);
    expect(files['fixed.u8']?.length).toBe(108);
    // 12 clamped dofs
    expect([...(files['fixed.u8'] ?? [])].reduce((sum, flag) => sum + flag, 0)).toBe(12);
    // the first element is the first Kuhn tetrahedron of cell (0, 0, 0): node indices 0, 1, 3 or alike, all below the node count
    const indices = new Uint32Array(Uint8Array.from(files['elements.u32'] ?? []).buffer);
    expect(Math.max(...indices)).toBe(35);
    const job = JSON.parse(files['job.json']?.toString() ?? '{}') as Record<string, unknown> & {
      settings: { filter: { radius: number }; maxIterations: number; deadlineS: number; startIteration: number };
      loadCases: { name: string; loads: { dof: number; value: number }[] }[];
    };
    expect(job).toMatchObject({
      version: 1,
      discretization: 'mesh',
      mesh: { nodes: 'nodes.f64', elements: 'elements.u32', elementType: 'C3D4', designMask: 'design_mask.u8' },
      material: { e0: 1000, nu: 0.3 },
      volumeFraction: 0.5,
      objective: { kind: 'minCompliance' },
      fixedDofs: 'fixed.u8',
    });
    expect(job.settings.filter.radius).toBeCloseTo(
      meshStudyOf(model.doc, model.analysisId, model.studyId).settings.filter.radius.value,
      12,
    );
    expect(job.settings.maxIterations).toBe(300);
    expect(job.settings.startIteration).toBe(0);
    expect(job.loadCases[0]?.name).toBe('LC1');
    expect(job.loadCases[0]?.loads.reduce((sum, row) => sum + (row.dof % 3 === 2 ? row.value : 0), 0)).toBeCloseTo(-1, 12);
    const recorded = meshStudyOf(host.current(), model.analysisId, model.studyId);
    expect(recorded.result?.grid).toMatchObject({ kind: 'mesh', elements: 48, active: 48 });
    expect(recorded.result?.iterations).toBe(3);
    expect(recorded.derivedEntityId).toBeDefined();
    const artifact = store.get(recorded.result?.fieldHash ?? '') as FeTopologyMeshArtifact;
    expect(artifact.kind).toBe('fe_topology_mesh');
    expect(artifact.meshHash).toBe(model.meshHash);
    expect(result.summary).toContain('mesh C3D4');
    expect(result.summary).toContain('TOP_LOAD_ON_FIXED_DOF: fake');
    expect(job).toMatchObject({ preconditioner: 'amg' });
    // the preconditioner the run used and its solver warnings are kept (the transient ones are not), and the report and the check show them
    expect(artifact.solver).toMatchObject({ kind: 'jacobi', warnings: [{ code: 'TOP_SOLVER_FALLBACK' }] });
    expect(artifact.solver.warnings).toHaveLength(1);
    const ctx = { ...defaultContext(), feaArtifacts: store };
    const report = execute(host.current(), 'topology_report', { studyId: model.studyId }, ctx);
    expect(JSON.stringify(report.data)).toContain('"kind":"jacobi"');
    const check = execute(host.current(), 'check_topology', { studyId: model.studyId }, ctx);
    expect(JSON.stringify(check.data)).toContain('TOP_SOLVER_FALLBACK');
  });

  it('passes the study solver setting as the job preconditioner', async () => {
    const model = stored(meshStudyModel());
    const set = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, solver: 'jacobi' },
      { ...defaultContext(), feaArtifacts: store },
    );
    expect(set.rejected, set.summary).not.toBe(true);
    const runner = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf({ ...model, doc: set.document }), { store, runner });
    expect(JSON.parse(runner.calls[0]?.files['job.json']?.toString() ?? '{}')).toMatchObject({ preconditioner: 'jacobi' });
  });

  it('passes the AMG precision setting as the job amgPrecision key, and omits it when unset', async () => {
    const model = stored(meshStudyModel());
    const set = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, amgPrecision: 'mixed' },
      { ...defaultContext(), feaArtifacts: store },
    );
    expect(set.rejected, set.summary).not.toBe(true);
    const mixed = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf({ ...model, doc: set.document }), { store, runner: mixed });
    expect(JSON.parse(mixed.calls[0]?.files['job.json']?.toString() ?? '{}')).toMatchObject({
      preconditioner: 'amg',
      amgPrecision: 'mixed',
    });
    const plain = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf(model), { store, runner: plain });
    expect(JSON.parse(plain.calls[0]?.files['job.json']?.toString() ?? '{}')).not.toHaveProperty('amgPrecision');
  });

  it('writes the symmetry planes and the extrusion axis into job.json', async () => {
    const model = stored(meshStudyModel());
    const set = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, manufacturing: { symmetry: ['XZ', 'XY'], extrusion: { axis: 'z' } } },
      { ...defaultContext(), feaArtifacts: store },
    );
    expect(set.rejected, set.summary).not.toBe(true);
    const runner = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf({ ...model, doc: set.document }), { store, runner });
    const job = JSON.parse(runner.calls[0]?.files['job.json']?.toString() ?? '{}') as Record<string, unknown> & {
      settings: Record<string, unknown>;
    };
    expect(job['symmetry']).toEqual(['XY', 'XZ']);
    expect(job.settings['extrusion']).toBe('z');
    const plain = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf(model), { store, runner: plain });
    const none = JSON.parse(plain.calls[0]?.files['job.json']?.toString() ?? '{}') as Record<string, unknown> & {
      settings: Record<string, unknown>;
    };
    expect('symmetry' in none || 'extrusion' in none.settings).toBe(false);
  });

  it('keeps the native symmetry / extrusion refusal codes', async () => {
    const model = stored(meshStudyModel());
    for (const code of ['TOP_SYMMETRY_UNPAIRED', 'TOP_EXTRUSION_COLUMN_MIXED']) {
      const result = await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf(model), {
        store,
        runner: fakeRunner({ fail: { code, message: `${code}: mesh is not symmetric` } }),
      });
      expect((result.data as { code: string }).code).toBe(code);
    }
  });

  it('writes the gravity of a load case and the density of the material into job.json', async () => {
    const model = stored(meshStudyModel({ load: 'gravity' }));
    const set = execute(
      model.doc,
      'set_topology_settings',
      { studyId: model.studyId, optimizer: 'mma' },
      { ...defaultContext(), feaArtifacts: store },
    );
    const host = hostOf({ ...model, doc: set.document });
    const runner = fakeRunner();
    const result = await runTopologySolve(model.studyId, { timeoutS: 60 }, host, { store, runner });
    expect(result.isError, result.summary).toBe(false);
    const job = JSON.parse(runner.calls[0]?.files['job.json']?.toString() ?? '{}') as {
      density: number;
      loadCases: { gravity: number[]; loads: unknown[] }[];
      settings: { optimizer: string };
    };
    expect(job.density).toBeCloseTo(1e-9, 20);
    expect(job.loadCases[0]?.gravity).toEqual([0, 0, -9810]);
    expect(job.loadCases[0]?.loads).toEqual([]);
    expect(job.settings.optimizer).toBe('mma');
    const plain = fakeRunner();
    await runTopologySolve(model.studyId, { timeoutS: 60 }, hostOf(stored(meshStudyModel())), { store, runner: plain });
    const noGravity = JSON.parse(plain.calls[0]?.files['job.json']?.toString() ?? '{}') as Record<string, unknown>;
    expect(noGravity).not.toHaveProperty('density');
  });

  it('refuses without the mesh, without the binary, with a refused set-up and maps a native size error', async () => {
    const model = meshStudyModel();
    const noMesh = await runTopologySolve(model.studyId, {}, hostOf(model), { store, runner: fakeRunner() });
    expect(noMesh.isError).toBe(true);
    expect((noMesh.data as { code: string }).code).toBe('TOP_MESH_MISSING');
    stored(model);
    const none: ComputeRunner = { binary: null, run: () => Promise.reject(new Error('never')), version: () => Promise.resolve('unknown') };
    const missing = await runTopologySolve(model.studyId, {}, hostOf(model), { store, runner: none });
    expect((missing.data as { code: string }).code).toBe('TOP_TOOL_MISSING');
    const failing = fakeRunner({ fail: { code: 'TOP_MESH_TOO_LARGE', message: '2e6 DOFs' } });
    const large = await runTopologySolve(model.studyId, {}, hostOf(model), { store, runner: failing });
    expect((large.data as { code: string; nativeCode: string }).code).toBe('TOP_MESH_TOO_LARGE');
    const broken = fakeRunner({ fail: { code: 'NATIVE_JOB_INPUT', message: 'element 3 is inverted' } });
    const inverted = await runTopologySolve(model.studyId, {}, hostOf(model), { store, runner: broken });
    expect((inverted.data as { code: string }).code).toBe('TOP_SOLVER_FAILED');
    const gravity = stored(meshStudyModel({ load: 'gravity' }));
    const refused = await runTopologySolve(gravity.studyId, {}, hostOf(gravity), { store, runner: fakeRunner() });
    expect((refused.data as { code: string }).code).toBe('TOP_SETUP_INVALID');
    expect(refused.summary).toContain('gravity');
  });

  it('checkpoints at the deadline and resumes with the start files of the mesh job', async () => {
    const model = stored(meshStudyModel());
    const host = hostOf(model);
    const first = await runTopologySolve(model.studyId, { timeoutS: 30 }, host, { store, runner: fakeRunner({ status: 'checkpoint' }) });
    expect((first.data as { code: string; resumable?: boolean }).resumable).toBe(true);
    expect(meshStudyOf(host.current(), model.analysisId, model.studyId).result).toBeUndefined();
    const second = fakeRunner();
    const resumed = await runTopologySolve(model.studyId, { resumeFromLast: true, timeoutS: 30 }, host, { store, runner: second });
    expect(resumed.isError, resumed.summary).toBe(false);
    const files = second.calls[0]?.files ?? {};
    expect(files['start.f64']?.length).toBe(8 * 48);
    const job = JSON.parse(files['job.json']?.toString() ?? '{}') as { startDesign: string; settings: { startIteration: number } };
    expect(job.startDesign).toBe('start.f64');
    expect(job.settings.startIteration).toBe(3);
    expect(resumed.summary).toContain('resumed after 3 iterations');
  });
});

describe('topology_solve of a mesh study with the real llull-compute', () => {
  for (const order of [1, 2] as const)
    native(
      `optimises a cantilever on a C3D${order === 1 ? 4 : 10} mesh end to end, twice with the same field`,
      async () => {
        const model = stored(meshStudyModel({ order, cells: [6, 1, 1], size: [6, 1, 1] }));
        const configured = execute(
          model.doc,
          'set_topology_settings',
          { studyId: model.studyId, maxIterations: 12, filter: { kind: 'density', radius: 0.8 } },
          { ...defaultContext(), feaArtifacts: store },
        ).document;
        const solveOnce = async (): Promise<{ hash: string; study: ReturnType<typeof meshStudyOf>; artifact: FeTopologyMeshArtifact }> => {
          const host = hostOf({ ...model, doc: configured });
          const result = await runTopologySolve(model.studyId, { timeoutS: 300 }, host, { store, runner: createComputeRunner({}, BINARY) });
          expect(result.isError, result.summary).toBe(false);
          const study = meshStudyOf(host.current(), model.analysisId, model.studyId);
          return {
            hash: study.result?.fieldHash ?? '',
            study,
            artifact: store.get(study.result?.fieldHash ?? '') as FeTopologyMeshArtifact,
          };
        };
        const first = await solveOnce();
        const { artifact, study } = first;
        expect(artifact.solver).toMatchObject({ job: 'topopt', device: 'cpu', deterministic: true });
        expect(artifact.iterations).toBeGreaterThan(0);
        expect(artifact.iterations).toBeLessThanOrEqual(12);
        expect(artifact.compliance).toBeGreaterThan(0);
        expect(Number.isFinite(artifact.compliance)).toBe(true);
        expect(artifact.grid).toMatchObject({
          kind: 'mesh',
          meshHash: model.meshHash,
          elements: 36,
          elementType: order === 1 ? 'C3D4' : 'C3D10',
        });
        expect(study.result?.volumeFraction).toBeGreaterThan(0.4);
        expect(study.result?.volumeFraction).toBeLessThan(0.6);
        expect(study.result?.grid).toMatchObject({ kind: 'mesh' });
        expect(study.derivedEntityId).toBeDefined();
        const second = await solveOnce();
        expect(second.hash).toBe(first.hash);
      },
      120_000,
    );

  native(
    'optimises a self-weight cantilever (gravity, MMA) end to end and reports the gravity facts',
    async () => {
      const model = stored(meshStudyModel({ load: 'gravity', cells: [6, 1, 1], size: [6, 1, 1] }));
      const configured = execute(
        model.doc,
        'set_topology_settings',
        { studyId: model.studyId, optimizer: 'mma', maxIterations: 12, filter: { kind: 'density', radius: 0.8 } },
        { ...defaultContext(), feaArtifacts: store },
      ).document;
      const host = hostOf({ ...model, doc: configured });
      const result = await runTopologySolve(model.studyId, { timeoutS: 300 }, host, { store, runner: createComputeRunner({}, BINARY) });
      expect(result.isError, result.summary).toBe(false);
      const study = meshStudyOf(host.current(), model.analysisId, model.studyId);
      const artifact = store.get(study.result?.fieldHash ?? '') as FeTopologyMeshArtifact;
      expect(artifact.optimizer).toBe('mma');
      expect(artifact.compliance).toBeGreaterThan(0);
      expect(Number.isFinite(artifact.compliance)).toBe(true);
      expect(artifact.iterations).toBeGreaterThan(0);
      expect(result.summary).not.toContain('TOP_OC_GRAVITY');
      expect(artifact.solver.kind).toBe('multigrid');
    },
    120_000,
  );
});
