/**
 * `fatigue_field` transport (PHY-07 TR-FAT-41, RS1 RS-7): the pure @cae builder writes the job (`fatigueFieldInput`), `llull-compute post
 * fatigue` damages every node, the field is stored as a content-addressed artifact reachable under the case input hash, and the hot spots
 * come back through the read-only `compute_fatigue` command (which re-reads and checks the artifact). The document is never written.
 */

import type { CfdResultPort } from '@core/model/cfdResult';
import type { FeaHost, FeaToolResult } from '@protocol/index';
import { isEvaluationFailure, fatigueFieldArtifact, fatigueFieldInput, FIELD_COMPONENTS, readFatigueField } from '@cae/index';
import type { FeArtifactCache } from '../fea/artifactStore';
import { feaFailure } from '../fea/feaCommon';
import type { JobEvent } from './jobEvent';
import { f64Bytes, f64Values, readOutput, withJobFolder, type ComputeRunner } from './computeJob';

export const DEFAULT_NATIVE_TIMEOUT_S = 600;
const TOOL = 'fatigue_field';

export interface NativeDeps {
  readonly store: FeArtifactCache;
  readonly runner: ComputeRunner;
  /** The result port the host's `applyCommand` runs its commands with (`cfd_solve gridStudy` dry-runs its study command over the same one). */
  readonly cfdResults?: CfdResultPort;
  readonly env?: NodeJS.ProcessEnv;
  /** One human-readable line per solver iteration (topology_solve; the CLI prints it with `--progress`). */
  readonly onProgress?: (line: string) => void;
  /** The same reports as structured events (cfd_solve over POST /exchange: the backend publishes them to /live). */
  readonly onJobEvent?: (event: JobEvent) => void;
}

export interface FatigueFieldOptions {
  readonly timeoutS?: number;
}

/**
 * @failure input problems -> the FAT_* code of `fatigueFieldInput` (e.g. FAT_RESULTS_STALE); binary absent -> NATIVE_TOOL_MISSING (compute_fatigue keeps
 *   refusing FE cases with FAT_RESULTS_MISSING); timeout / job error / protocol or output hash problem -> NATIVE_TIMEOUT / the job code / NATIVE_PROTOCOL
 */
export async function runFatigueField(
  caseId: string,
  options: FatigueFieldOptions,
  host: FeaHost,
  deps: NativeDeps,
): Promise<FeaToolResult> {
  const input = fatigueFieldInput(host.getDoc(), caseId, deps.store);
  if (isEvaluationFailure(input)) return feaFailure(TOOL, input.code, input.message, input.ids);
  const seconds = Math.max(1, Math.min(86_400, options.timeoutS ?? DEFAULT_NATIVE_TIMEOUT_S));
  const files = { 'job.json': JSON.stringify(input.job), 'tensors.f64': f64Bytes(input.tensors) };
  const outcome = await withJobFolder(
    files,
    async (folder) => {
      const run = await deps.runner.run(['post', 'fatigue'], folder, seconds * 1000);
      if (!run.ok) return { run, field: null };
      return { run, field: f64Values(await readOutput(folder, run, 'field.f64')) };
    },
    deps.env,
  ).catch((error: unknown) => ({ run: null, field: null, error: error instanceof Error ? error.message : String(error) }));
  if (outcome.run === null) return feaFailure(TOOL, 'NATIVE_PROTOCOL', 'error' in outcome ? outcome.error : 'job folder failure', [caseId]);
  const { run, field } = outcome;
  if (field === null) {
    const fallback =
      run.code === 'NATIVE_TOOL_MISSING'
        ? ' compute_fatigue keeps refusing this FE case (FAT_RESULTS_MISSING) until the field exists.'
        : '';
    return {
      ...feaFailure(TOOL, run.code ?? 'NATIVE_JOB_FAILED', `${run.message ?? 'llull-compute failed'}.${fallback}`, [caseId]),
      data: { code: run.code, log: run.log.slice(-4000) },
    };
  }
  const artifact = fatigueFieldArtifact(input, field, await deps.runner.version());
  if (typeof artifact === 'string') return feaFailure(TOOL, 'NATIVE_PROTOCOL', artifact, [caseId]);
  const fieldHash = deps.store.put(artifact);
  deps.store.alias(input.key, fieldHash);
  const stored = readFatigueField(deps.store, input);
  if (isEvaluationFailure(stored))
    return feaFailure(TOOL, stored.code, `the stored field cannot be read back: ${stored.message}`, [caseId]);
  const hotSpots = host.applyCommand('compute_fatigue', { caseId });
  return {
    summary: `fatigue_field ${caseId}: llull-compute damaged all ${input.nodeIds.length} nodes in ${run.elapsedMs} ms (field ${fieldHash.slice(0, 12)}, input ${input.key.slice(0, 12)}). ${hotSpots.summary}`,
    affected: hotSpots.affected,
    isError: hotSpots.isError,
    data: {
      caseId,
      fieldHash,
      fatigueInputHash: input.key,
      nodes: input.nodeIds.length,
      components: FIELD_COMPONENTS,
      skippedNodes: input.skippedNodes,
      elapsedMs: run.elapsedMs,
      engine: 'native-cpu',
      deterministic: true,
      computeFatigue: hotSpots.data,
    },
  };
}
