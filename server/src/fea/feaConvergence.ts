/**
 * run_convergence_study: one analysis re-meshed and re-solved at 3 to 6 mesh sizes (coarsest first: fail fast, cheap) through the SAME fea_mesh /
 * fea_solve transports, each level in an in-memory copy of the document (the case's own mesh controls are never touched), then
 * `record_convergence_study` on the real document. The server loops and forwards; the plan, the spacing and the values are pure @cae functions
 * (`planStudy`, `studyParams`), the GCI arithmetic is `@lib/convergence`.
 */

import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { FeMeshArtifact, FeResultsArtifact } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import type { ConvergenceStudyOptions, FeaHost, FeaSolveOptions, FeaToolResult } from '@protocol/index';
import type { FeArtifactStore } from './artifactStore';
import type { CaeHooks } from './caeHooks';
import { feaFailure } from './feaCommon';

const TOOL = 'run_convergence_study';

export interface FeaConvergenceDeps {
  readonly store: FeArtifactStore;
  readonly hooks: CaeHooks;
  /** The fea_mesh transport (the real one in the port; a fake in the tests). */
  readonly mesh: (analysisId: string, host: FeaHost) => Promise<FeaToolResult>;
  /** The fea_solve transport. */
  readonly solve: (analysisId: string, options: FeaSolveOptions, host: FeaHost) => Promise<FeaToolResult>;
}

/**
 * A host over a private copy of the document: commands run through `execute` against the store, nothing reaches the real document; the
 * caller's cancellation and progress sink pass through, so a level's native job stops with the study and reports its progress.
 */
export function levelHost(initial: CadDocument, store: FeArtifactStore, caller: FeaHost): FeaHost {
  let current = initial;
  return {
    getDoc: () => current,
    applyCommand: (name, params): FeaToolResult => {
      const result = execute(current, name, params, { ...defaultContext(), feaArtifacts: store });
      if (result.rejected !== true) current = result.document;
      return {
        summary: result.summary,
        affected: result.affected,
        isError: result.rejected === true,
        ...(result.error !== undefined ? { data: { code: result.error.code } } : {}),
      };
    },
    ...(caller.signal !== undefined ? { signal: caller.signal } : {}),
    ...(caller.onProgress !== undefined ? { onProgress: caller.onProgress } : {}),
  };
}

/** Reports "level i of n: <phase>" (study order, coarsest first) on the host's progress channel; `done` carries the level's element count and quantity. */
function reportLevel(
  host: FeaHost,
  analysisId: string,
  position: number,
  total: number,
  phase: 'meshing' | 'solving' | 'done',
  values: Readonly<Record<string, number>>,
): void {
  const message = `level ${position} of ${total}: ${phase}`;
  host.onProgress?.(
    `${TOOL} ${analysisId} ${message}${Object.entries(values)
      .map(([key, value]) => ` ${key}=${value}`)
      .join('')}`,
  );
  host.onJobEvent?.({
    op: TOOL,
    subject: analysisId,
    stage: phase,
    message,
    step: phase === 'done' ? position : position - 1,
    total,
    values: { level: position, levels: total, ...values },
  });
}

const causeOf = (result: FeaToolResult): string =>
  isRecord(result.data) && typeof result.data['code'] === 'string' ? result.data['code'] : 'unknown';

const levelFailure = (analysisId: string, index: number, stage: string, result: FeaToolResult): FeaToolResult => ({
  ...feaFailure(TOOL, 'VNV_LEVEL_FAILED', `level ${index} ${stage} failed with ${causeOf(result)}: ${result.summary}`, [analysisId]),
  data: { code: 'VNV_LEVEL_FAILED', level: index, stage, cause: causeOf(result) },
});

/**
 * @failure bad options -> VNV_PARAM_INVALID / VNV_RATIO_TOO_SMALL / VNV_CASE_UNSUPPORTED / FEA_ANALYSIS_NOT_FOUND; a level that does not mesh or
 *   solve -> VNV_LEVEL_FAILED with the 05 code in data.cause (the document is unchanged; finished levels stay in the artifact cache); a level mesh
 *   above the element cap -> VNV_LEVEL_TOO_LARGE (before its solve); the record command's refusal otherwise
 */
export async function runConvergenceStudy(
  analysisId: string,
  options: ConvergenceStudyOptions,
  host: FeaHost,
  deps: FeaConvergenceDeps,
): Promise<FeaToolResult> {
  const doc = host.getDoc();
  const plan = deps.hooks.planStudy(doc, analysisId, options);
  if (deps.hooks.isStudyRefusal(plan)) return feaFailure(TOOL, plan.code, plan.message, [analysisId]);
  const solveOptions = options.timeoutS === undefined ? {} : { timeoutS: options.timeoutS };
  const runs = new Map<number, { mesh: FeMeshArtifact; meshHash: string; results: FeResultsArtifact; resultsHash: string }>();
  const order = [...plan.levels].reverse();
  for (const [position0, level] of order.entries()) {
    const position = position0 + 1;
    const sandbox = levelHost(deps.hooks.levelDocumentOf(doc, analysisId, plan.refinement, level), deps.store, host);
    reportLevel(host, analysisId, position, order.length, 'meshing', { size: level.controls.globalSize });
    const meshed = await deps.mesh(analysisId, sandbox);
    if (meshed.isError) return levelFailure(analysisId, level.index, 'meshing', meshed);
    const meshSummary = sandbox.getDoc().analysis?.cases[analysisId]?.meshSummary;
    const elements = Object.values(meshSummary?.elements ?? {}).reduce((sum, count) => sum + count, 0);
    if (elements > deps.hooks.maxStudyElements)
      return feaFailure(
        TOOL,
        'VNV_LEVEL_TOO_LARGE',
        `level ${level.index} has ${elements} elements (cap ${deps.hooks.maxStudyElements}): use fewer levels or a coarser finest size`,
        [analysisId],
      );
    reportLevel(host, analysisId, position, order.length, 'solving', { size: level.controls.globalSize, elements });
    const solved = await deps.solve(analysisId, solveOptions, sandbox);
    if (solved.isError) return levelFailure(analysisId, level.index, 'solving', solved);
    const recorded = sandbox.getDoc().analysis?.cases[analysisId];
    const meshHash = recorded?.meshSummary?.meshHash;
    const resultsHash = recorded?.results?.resultsHash;
    const mesh = meshHash === undefined ? null : deps.store.get(meshHash);
    const results = resultsHash === undefined ? null : deps.store.get(resultsHash);
    if (meshHash === undefined || resultsHash === undefined || mesh?.kind !== 'fe_mesh' || results?.kind !== 'fe_results')
      return feaFailure(TOOL, 'VNV_LEVEL_FAILED', `level ${level.index}: the mesh or results artifact cannot be read back from the store`, [
        analysisId,
      ]);
    runs.set(level.index, { mesh, meshHash, results, resultsHash });
    const reading = deps.hooks.levelReading(doc, analysisId, plan, {
      index: level.index,
      controls: level.controls,
      h: level.h,
      mesh,
      meshHash,
      results,
      resultsHash,
    });
    reportLevel(host, analysisId, position, order.length, 'done', {
      size: level.controls.globalSize,
      elements,
      ...(reading !== null && Number.isFinite(reading) ? { value: reading } : {}),
    });
  }
  const ordered = plan.levels.flatMap((level) => {
    const run = runs.get(level.index);
    return run === undefined ? [] : [{ index: level.index, controls: level.controls, h: level.h, ...run }];
  });
  const study = deps.hooks.studyParams(doc, analysisId, plan, ordered, options);
  if (deps.hooks.isStudyRefusal(study)) return feaFailure(TOOL, study.code, study.message, [analysisId]);
  const recorded = host.applyCommand('record_convergence_study', { analysisId, study });
  return {
    summary: `${TOOL}: ${ordered.length} levels, globalSize ${ordered.map((run) => run.controls.globalSize.toPrecision(4)).join(' / ')}. ${recorded.summary}`,
    affected: recorded.affected,
    isError: recorded.isError,
    data: {
      levels: ordered.map((run) => ({
        index: run.index,
        globalSize: run.controls.globalSize,
        meshHash: run.meshHash,
        resultsHash: run.resultsHash,
      })),
      ratio: plan.ratio,
      next: 'check_verification',
    },
  };
}
