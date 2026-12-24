/** The `FeaToolsPort` of the server and CLI: Netgen through the llull-mesh sidecar (implicit fields through llull-compute), CalculiX through a tracked child, artifacts in the store. */

import type { FeaToolsPort } from '@protocol/index';
import { getGeometryKernel } from '@core/geometry/kernel';
import { guardedKernel } from '@core/commands/kernelMeshGuard';
import { positiveInteger } from '../shared/env';
import { defaultFeArtifactStore } from './artifactStore';
import { caeHooks } from './caeHooks';
import { createCcxRunner } from './ccxProcess';
import { runAmCalibration } from './feaCalibrate';
import { runConvergenceStudy } from './feaConvergence';
import { runFeaExport } from './feaExport';
import { runFeaImportField } from './feaImportField';
import { runFeaImportResults } from './feaImportResults';
import { runFeaMesh, type MesherResponse } from './feaMesh';
import { runFieldMesh } from './fieldMesh';
import { runFeaSolve } from './feaSolve';
import { stopFeaRuns, stoppableRun } from './runs';
import { callNativeMesher } from './nativeMesher';
import { nativeBinaryPath, nativeInstallHint } from '../native/nativeBinary';
import { cancellableRunner, createComputeRunner } from '../native/computeJob';
import { nativeMappingStep } from '../native/mapField';
import { randomPostStep } from '../native/randomField';
/** The kernel FEA geometry is built with, outside `execute`: the same scan cap as commands (DES-7e), so a scan part falls to its stored-mesh branch. */ const guardedFeaKernel =
  (): ReturnType<typeof getGeometryKernel> => {
    const kernel = getGeometryKernel();
    return kernel === null ? null : guardedKernel(kernel);
  };

const DEFAULT_MESH_TIMEOUT_MS = 600_000;

/** Without llull-mesh meshing answers FEA_TOOL_MISSING; solving and exporting an existing mesh still work. */
export function createFeaToolsPort(env: NodeJS.ProcessEnv = process.env): FeaToolsPort {
  const timeoutMs = positiveInteger(env['LLULL_FEA_MESH_TIMEOUT_MS'], DEFAULT_MESH_TIMEOUT_MS);
  const store = defaultFeArtifactStore();
  const ccx = createCcxRunner(env);
  const keepJobs = env['LLULL_FEA_KEEP'] === '1';
  const runner = createComputeRunner(env);
  const mesher = async (request: Record<string, unknown>, signal?: AbortSignal): Promise<MesherResponse> => {
    const binary = nativeBinaryPath('llull-mesh', env);
    if (binary === null) throw new Error(`${nativeInstallHint('llull-mesh')}; FEA_TOOL_MISSING`);
    return callNativeMesher(binary, request, timeoutMs, env, signal);
  };
  const mesh: FeaToolsPort['mesh'] = (analysisId, host) =>
    runFeaMesh(analysisId, host, {
      mesher,
      store,
      hooks: caeHooks,
      kernel: guardedFeaKernel,
      fieldMesh: (request, fieldHost) => runFieldMesh(request, fieldHost, { runner, store, hooks: caeHooks, env }),
    });
  const solve: FeaToolsPort['solve'] = (analysisId, options, host) => {
    const stoppable = cancellableRunner(runner, host.signal); // the native steps around CalculiX end with the run too
    return runFeaSolve(analysisId, options, host, {
      store,
      hooks: caeHooks,
      ccx,
      keepJobs,
      beforeDeck: nativeMappingStep({ store, runner: stoppable, env }, env),
      randomPost: randomPostStep(stoppable, env),
    });
  };
  // the port's entry points are the runs `fea_stop` can end; a study's own levels run under the study
  return {
    mesh: (analysisId, host) => stoppableRun('fea_mesh', analysisId, host, (own) => mesh(analysisId, own)),
    solve: (analysisId, options, host) => stoppableRun('fea_solve', analysisId, host, (own) => solve(analysisId, options, own)),
    stop: (analysisId) => Promise.resolve(stopFeaRuns(analysisId)),
    convergenceStudy: (analysisId, options, host) =>
      stoppableRun('run_convergence_study', analysisId, host, (own) =>
        runConvergenceStudy(analysisId, options, own, { store, hooks: caeHooks, mesh, solve }),
      ),
    calibrateInherentStrain: (analysisId, options, host) =>
      stoppableRun('am_calibrate_inherent_strain', analysisId, host, (own) => runAmCalibration(analysisId, options, own, { store, solve })),
    exportDeck: (analysisId, host, options) => Promise.resolve(runFeaExport(analysisId, host, { store, hooks: caeHooks }, options)),
    importResults: (analysisId, file, host) => Promise.resolve(runFeaImportResults(analysisId, file, host, { store, hooks: caeHooks })),
    importField: (analysisId, table, host) => Promise.resolve(runFeaImportField(analysisId, table, host, { store, hooks: caeHooks })),
  };
}
