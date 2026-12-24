/**
 * The native transports in the `llull` CLI (RS1 §2: CLI-first, local only): run in-process
 * against the local document (their schema-only definitions are `@protocol/nativeTools`). They never change the document: results are artifacts read back by read-only registry commands.
 *   fatigue_field  FE fatigue case -> llull-compute post fatigue (every node) -> FatigueField artifact -> compute_fatigue
 *   fea_map_field  thermo_static interpolate field -> llull-compute post map -> mapped-field artifact (read by the fea_solve deck)
 *   fea_render     render_fea_results with the pixel raster in llull-compute raster (raster=auto|ts|cpu|gpu)
 *   mtest_run      optional user-installed MFront / MTest (not llull-compute): runs an MTest script, returns its result table
 *   auto_route     route_problem -> llull-compute route (plant 02 RTE V2 A*) -> auto_route_pipe { solution } (validated, then committed)
 *   stackup_monte_carlo  analyze_stackup with the Monte Carlo above the TS cap in llull-compute stats (GDT TR-GDT-22)
 *   vortex_lattice_solve analyze_vortex_lattice with the influence build + dense LU in llull-compute panel (AER M3)
 *   explicit_run   explicit_dynamics case -> llull-compute explicit -> fe_explicit artifact -> record_explicit_results (PHY-19 RS-8)
 *   scan_import / scan_list  point-cloud file -> llull-compute cloud import -> asset store (`../scan/scanTools.ts`, plant 10)
 *   cfd_solve, cfd_stop, cfd_probe, cfd_slice, cfd_streamlines, cfd_render   flow solve / stop / result queries (12 CFD M2 + M3a, `../cfd/cfdTools.ts`)
 */

import type { FeaHost } from '@protocol/index';
import type { CommandOutcome } from '@protocol/restProtocol';
import type { HostTool } from '@protocol/hostTool';
import {
  autoRouteTool,
  explicitRunTool,
  fatigueFieldTool,
  feaMapFieldTool,
  feaRenderTool,
  meshAssetsTool,
  meshImportTool,
  mtestRunTool,
  scanImportTool,
  scanListTool,
  stackupMonteCarloTool,
  topologySolveTool,
  vortexLatticeSolveTool,
} from '@protocol/nativeTools';
import { defaultFeArtifactStore } from '../fea/artifactStore';
import type { JobEvent } from './jobEvent';
import { cancellableRunner, createComputeRunner } from './computeJob';
import { runFatigueField, type NativeDeps } from './fatigueField';
import { runMapField } from './mapField';
import { runTopologySolve } from './topologySolve';
import { runFeaRender } from './renderField';
import { runAutoRoute } from './autoRoute';
import { runStackupTool } from './stackupMonteCarlo';
import { runVortexLatticeTool } from './vortexLattice';
import { runExplicitRun } from './explicitRun';
import { defaultScanDeps, runScanTool } from '../scan/scanTools';
import { runMeshHostTool } from '../meshAssets/meshTools';
import { runMtestTool } from '../mfront/mtestTool';
import { CFD_TOOL_NAMES, runCfdTool } from '../cfd/cfdTools';
import { cfdResultPort } from '../cfd/resultPort';

type NativeHost = FeaHost & {
  readonly onProgress?: (line: string) => void;
  readonly onJobEvent?: (event: JobEvent) => void;
  readonly signal?: AbortSignal;
};

function defaultDeps(env: NodeJS.ProcessEnv, host: NativeHost): NativeDeps {
  const { onProgress, onJobEvent, signal } = host;
  const store = defaultFeArtifactStore();
  return {
    store,
    cfdResults: cfdResultPort(store),
    // every job a transport starts ends with its caller (topology, explicit, routing, post-processing ...)
    runner: cancellableRunner(createComputeRunner(env), signal),
    env,
    ...(onProgress !== undefined ? { onProgress } : {}),
    ...(onJobEvent !== undefined ? { onJobEvent } : {}),
  };
}

type Run = (params: unknown, host: NativeHost, deps: NativeDeps) => Promise<CommandOutcome | null>;

/** `run` with the params parsed by `tool` (its zod object), or the tool's invalid-params refusal. */
function parsed<P>(tool: HostTool<P>, run: (args: P, host: NativeHost, deps: NativeDeps) => Promise<CommandOutcome | null>): [string, Run] {
  return [
    tool.name,
    async (params, host, deps) => {
      const checked = tool.parse(params);
      return checked.ok ? run(checked.params, host, deps) : { ...checked.outcome, changed: false };
    },
  ];
}

/** A run whose result may have replaced the host document (`changed`). */
async function tracked(host: NativeHost, run: () => Promise<Omit<CommandOutcome, 'changed'>>): Promise<CommandOutcome> {
  const before = host.getDoc();
  const result = await run();
  return { ...result, changed: host.getDoc() !== before };
}

const timeoutOf = (args: { readonly timeoutS?: number | undefined }): { readonly timeoutS?: number } =>
  args.timeoutS === undefined ? {} : { timeoutS: args.timeoutS };
const deviceOf = <D>(args: { readonly device?: D | undefined }): { readonly device?: D } =>
  args.device === undefined ? {} : { device: args.device };

const RUNS: ReadonlyMap<string, Run> = new Map<string, Run>([
  parsed(scanImportTool, (args, host, deps) =>
    runScanTool(scanImportTool.name, args, defaultScanDeps(deps.env, host.onProgress, host.signal)),
  ),
  parsed(scanListTool, (args, host, deps) => runScanTool(scanListTool.name, args, defaultScanDeps(deps.env, host.onProgress))),
  parsed(meshImportTool, (args, host) => Promise.resolve(runMeshHostTool(meshImportTool.name, args, host.getDoc().units))),
  parsed(meshAssetsTool, (args, host) => Promise.resolve(runMeshHostTool(meshAssetsTool.name, args, host.getDoc().units))),
  parsed(mtestRunTool, (args) => runMtestTool(args)),
  parsed(feaRenderTool, async (args, host, deps) => ({ ...(await runFeaRender(args, host, deps)), changed: false })),
  parsed(stackupMonteCarloTool, async (args, host, deps) => ({ ...(await runStackupTool(args, host, deps)), changed: false })),
  parsed(vortexLatticeSolveTool, async (args, host, deps) => ({ ...(await runVortexLatticeTool(args, host, deps)), changed: false })),
  parsed(topologySolveTool, (args, host, deps) =>
    tracked(host, () =>
      runTopologySolve(
        args.studyId,
        { ...timeoutOf(args), ...(args.resumeFromLast === true ? { resumeFromLast: true } : {}), ...deviceOf(args) },
        host,
        deps,
      ),
    ),
  ),
  parsed(autoRouteTool, (args, host, deps) => {
    const { maxExpansions } = args;
    const options = { ...timeoutOf(args), ...(maxExpansions !== undefined && maxExpansions > 0 ? { maxExpansions } : {}) };
    return tracked(host, () => runAutoRoute(args, options, host, deps));
  }),
  parsed(explicitRunTool, (args, host, deps) =>
    tracked(host, () => runExplicitRun(args.analysisId, { ...timeoutOf(args), ...deviceOf(args) }, host, deps)),
  ),
  parsed(fatigueFieldTool, async (args, host, deps) => ({
    ...(await runFatigueField(args.caseId, timeoutOf(args), host, deps)),
    changed: false,
  })),
  parsed(feaMapFieldTool, async (args, host, deps) => ({
    ...(await runMapField(args.analysisId, timeoutOf(args), host, deps)),
    changed: false,
  })),
  // the flow transports parse their params themselves (`../cfd/cfdTools.ts`), CFD_PARAM_INVALID on a bad call
  ...CFD_TOOL_NAMES.map((name): [string, Run] => [name, (params, host, deps) => runCfdTool(name, params, host, deps, host.signal)]),
]);

export const isNativeTool = (name: string): boolean => RUNS.has(name);

/**
 * Runs a native transport against `host` (params parsed by the tool's zod object first); null for any other tool name.
 * @failure invalid params -> the tool's invalid-params refusal (CMD_INVALID_PARAMS, or its family's code); transport failures are outcomes (never throws)
 */
export async function runNativeTool(
  name: string,
  params: unknown,
  host: NativeHost,
  deps: NativeDeps = defaultDeps(process.env, host),
): Promise<CommandOutcome | null> {
  const run = RUNS.get(name);
  return run === undefined ? null : run(params, host, deps);
}
