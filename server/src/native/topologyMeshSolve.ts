/**
 * `topology_solve` of a mesh study (UNSTRUCTURED_SPEC §5, §11): `buildTopologyMeshJob` (@cae) turns the study and its 05 mesh artifact into nodes,
 * elements, design mask, nodal loads and fixed dofs; `llull-compute topopt` (discretization mesh) writes `xPhys.f32` / `design.f64` /
 * `displacements.f64` / `state.json` / `result.json`; the field becomes an `fe_topology_mesh` artifact and `record_topology_result` recomputes and
 * records its summary. Deadline, checkpoint and resume work as on the voxel path.
 */

import { withFullResolution } from '@core/geometry/entityTriangles';
import type { FeMeshArtifact } from '@core/model/analysis';
import type { FeTopologyMeshArtifact } from '@core/model/topology';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { FEA_SOLVE_TIMEOUT_S } from '@protocol/index';
import {
  buildTopologyMeshArtifact,
  buildTopologyMeshJob,
  type TopologyMeshJob,
  type TopologySolveOutput,
  topologyMeshSummary,
} from '@cae/index';
import type { MeshStudy } from '@cae/index';
import { defaultMeshAssetStore } from '../meshAssets/store';
import { readOutput, withJobFolder } from './computeJob';
import type { NativeDeps } from './fatigueField';
import { loadResume, saveResume, type ResumeState } from './topologyJobFiles';
import { meshResumeKey, topologyMeshFiles } from './topologyMeshFiles';
import {
  DEFAULT_TOPOLOGY_TIMEOUT_S,
  deadlineOf,
  failure,
  missingTool,
  type Outputs,
  parseResult,
  progressLine,
  resumeStateOf,
  TOOL,
  topCode,
  type TopologySolveOptions,
} from './topologySolveCommon';

interface Solved {
  readonly artifact: FeTopologyMeshArtifact;
  readonly elapsedMs: number;
  readonly warnings: readonly { readonly code: string; readonly message: string }[];
  readonly resumedFrom: number;
  readonly state: ResumeState;
}

interface Checkpointed {
  readonly checkpoint: true;
  readonly deadlineS: number;
  readonly elapsedMs: number;
  readonly state: ResumeState;
}

/** The native run of a mesh job: job folder, `llull-compute topopt`, outputs read back (hash-checked). */
async function solveMesh(
  job: TopologyMeshJob,
  studyId: string,
  options: TopologySolveOptions,
  deps: NativeDeps,
  resume: ResumeState | null,
): Promise<Solved | Checkpointed | FeaToolResult> {
  const seconds = Math.min(FEA_SOLVE_TIMEOUT_S.max, Math.max(FEA_SOLVE_TIMEOUT_S.min, options.timeoutS ?? DEFAULT_TOPOLOGY_TIMEOUT_S));
  const deadlineS = deadlineOf(seconds);
  const files = topologyMeshFiles(
    job,
    options.device ?? 'cpu',
    resume === null
      ? undefined
      : {
          design: resume.design,
          ...(resume.displacements === undefined ? {} : { displacements: resume.displacements }),
          ...(resume.state === undefined ? {} : { state: resume.state }),
          ...(resume.mma === undefined ? {} : { mma: resume.mma }),
          iterationsDone: resume.iterations,
        },
    deadlineS,
  );
  const sink = deps.onProgress;
  const outcome = await withJobFolder(
    files,
    async (folder) => {
      const run = await deps.runner.run(
        ['topopt'],
        folder,
        seconds * 1000,
        sink === undefined ? undefined : (event) => sink(progressLine(event, resume?.iterations ?? 0)),
      );
      if (!run.ok) return { run, outputs: null };
      const optional = async (name: string): Promise<Buffer | undefined> =>
        run.outputs.some((entry) => entry.path === name) ? readOutput(folder, run, name) : undefined;
      const [field, design, result, displacements, state, mma] = await Promise.all([
        readOutput(folder, run, 'xPhys.f32'),
        readOutput(folder, run, 'design.f64'),
        readOutput(folder, run, 'result.json'),
        optional('displacements.f64'),
        optional('state.json'),
        optional('mma.f64'),
      ]);
      const outputs: Outputs = {
        field,
        design,
        result,
        ...(displacements === undefined ? {} : { displacements }),
        ...(state === undefined ? {} : { state }),
        ...(mma === undefined ? {} : { mma }),
      };
      return { run, outputs };
    },
    deps.env,
  ).catch((error: unknown) => ({ error: error instanceof Error ? error.message : String(error) }));
  if ('error' in outcome) return failure('TOP_SOLVER_FAILED', `the job folder or its outputs failed: ${outcome.error}`, [studyId]);
  const { run, outputs } = outcome;
  if (outputs === null) {
    const code = topCode(run);
    if (code === 'TOP_TOOL_MISSING') return missingTool(studyId);
    return failure(code, `${run.message ?? 'llull-compute failed'}. Last output:\n${run.log.slice(-2000)}`, [studyId], {
      nativeCode: run.code,
      log: run.log.slice(-4000),
    });
  }
  const parsed = parseResult(outputs.result.toString('utf8'), await deps.runner.version());
  if (typeof parsed === 'string') return failure('TOP_SOLVER_FAILED', parsed, [studyId]);
  const before = resume?.iterations ?? 0;
  const history = [...(resume?.history ?? []), ...parsed.history.map((row) => ({ ...row, it: row.it + before }))];
  const state = resumeStateOf(outputs, parsed.iterations + before, history);
  if (parsed.status === 'checkpoint') return { checkpoint: true, deadlineS, elapsedMs: run.elapsedMs, state };
  const output: TopologySolveOutput = { ...parsed, status: parsed.status, iterations: parsed.iterations + before, history };
  const artifact = buildTopologyMeshArtifact(job, outputs.field, output, 'topopt');
  if (typeof artifact === 'string') return failure('TOP_SOLVER_FAILED', artifact, [studyId]);
  return { artifact, elapsedMs: run.elapsedMs, warnings: run.warnings, resumedFrom: before, state };
}

/**
 * @failure the mesh not in the store -> TOP_MESH_MISSING; job refusals -> their TOP_* code (TOP_MESH_STALE, TOP_MESH_UNSUPPORTED, TOP_SETUP_INVALID, ...);
 *   no binary -> TOP_TOOL_MISSING; native errors -> TOP_MESH_TOO_LARGE / TOP_SOLVER_FAILED, the deadline -> TOP_SOLVER_TIMEOUT with `resumable: true`
 */
export async function runTopologyMeshSolve(
  study: MeshStudy,
  options: TopologySolveOptions,
  host: FeaHost,
  deps: NativeDeps,
): Promise<FeaToolResult> {
  const studyId = study.id;
  // an `entity` region reads triangles: hand the job the stored meshes of asset-backed bodies, not their display level of detail
  const regionIds = [...study.keepIn, ...study.keepOut].flatMap((region) => (region.kind === 'entity' ? [region.entityId] : []));
  const doc = withFullResolution(host.getDoc(), regionIds, defaultMeshAssetStore());
  const stored = deps.store.get(study.discretization.meshHash);
  const mesh: FeMeshArtifact | null = stored !== null && stored.kind === 'fe_mesh' ? stored : null;
  const built = buildTopologyMeshJob(doc, study, mesh);
  if (!built.ok) return failure(built.code, built.message, built.ids.length > 0 ? built.ids : [studyId]);
  const { job } = built;
  if (deps.runner.binary === null) return missingTool(studyId);
  const resume = options.resumeFromLast === true ? loadResume(deps.store.directory, studyId, meshResumeKey(job)) : null;
  const note =
    options.resumeFromLast === true && resume === null
      ? ' (resumeFromLast: no saved run of this study for these inputs, started from the uniform design)'
      : '';
  const solved = await solveMesh(job, studyId, options, deps, resume);
  if ('checkpoint' in solved) {
    saveResume(deps.store.directory, studyId, job, solved.state);
    return failure(
      'TOP_SOLVER_TIMEOUT',
      `the deadline of ${solved.deadlineS} s was reached after ${solved.state.iterations} iteration(s) (${solved.elapsedMs} ms): the run is checkpointed, re-run topology_solve with resumeFromLast=true to continue it${note}.`,
      [studyId],
      { nativeCode: 'TOP_DEADLINE', resumable: true, iterations: solved.state.iterations, deadlineS: solved.deadlineS },
    );
  }
  if (!('artifact' in solved)) return solved;
  const { artifact } = solved;
  const fieldHash = deps.store.put(artifact);
  saveResume(deps.store.directory, studyId, job, solved.state);
  const summary = topologyMeshSummary(doc, study, artifact, fieldHash, mesh);
  if (typeof summary === 'string') return failure('TOP_SUMMARY_MISMATCH', summary, [studyId, fieldHash]);
  const recorded = host.applyCommand('record_topology_result', { studyId, fieldHash, summary });
  const resumed = solved.resumedFrom > 0 ? ` resumed after ${solved.resumedFrom} iterations;` : '';
  const warnings = solved.warnings.map((warning) => `${warning.code}: ${warning.message}`).join('; ');
  return {
    summary: `${TOOL}: ${artifact.solver.job} ${artifact.solver.version} (mesh ${job.elementType}, ${artifact.solver.device}${artifact.solver.deterministic ? ', deterministic' : ''}),${resumed} ${artifact.iterations} iterations in ${solved.elapsedMs} ms${note}${warnings === '' ? '' : ` [${warnings}]`}. ${recorded.summary}`,
    affected: recorded.affected,
    isError: recorded.isError,
    data: {
      studyId,
      fieldHash,
      inputHash: artifact.inputHash,
      solver: artifact.solver,
      iterations: artifact.iterations,
      status: artifact.status,
      compliance: artifact.compliance,
      ...(artifact.optimizer === undefined ? {} : { optimizer: artifact.optimizer }),
      ...(artifact.constraints === undefined ? {} : { constraints: artifact.constraints }),
      elapsedMs: solved.elapsedMs,
      ...(solved.resumedFrom > 0 ? { resumedFromIteration: solved.resumedFrom } : {}),
      ...(solved.warnings.length > 0 ? { warnings: solved.warnings } : {}),
      record: recorded.data,
    },
  };
}
