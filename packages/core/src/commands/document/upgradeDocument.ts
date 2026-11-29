/**
 * @affects sets `sweepFaceLayout: 'joined'`, rewrites the persistent face / edge names stored in feature steps and recipes, re-fits every fitted sweep by
 *   replaying the history; entities of fitted sweeps and of the steps whose names changed are affected
 * @invariant kernel-optional: a document with no fitted sweep only gets the marker; replaying needs `ctx.kernel` only when a live step needs it (a refusal names it)
 * @invariant an old face `f<k>` becomes the joined face holding ring-edge face k (`geometry/naming/sweepLayoutNames`); faces after the lateral ones (caps) shift down
 * @invariant all-or-nothing: any problem leaves the document unchanged; the recorded step is the upgrade itself, so a replay re-runs it as a no-op on the rewritten history
 * @failure already joined -> no-op, affected:[]; edge between two old faces of one joined face (it no longer exists), two fitted sweeps numbering differently,
 *   a step that fails after renaming (REF_LOST / REF_SPLIT), an entity the history does not regenerate, or a kernel-needing step without a kernel -> refused, document unchanged, summary lists them
 */

import type { CadDocument, FeatureStep, SweepEntity } from '../../model/types';
import { commonMapping, sweepFaceMapping, type FaceMapping } from '../../geometry/naming/sweepLayoutNames';
import { needsFittedFaces } from '../../geometry/sweepEval/realisation';
import { currentContext } from '../context';
import { kernelRefusal } from '../kernelRefusal';
import { defineCommand, z } from '../schema';
import { commandError, noop } from '../noop';
import type { CommandResult, ExecutionContext } from '../types';
import { noteReplayFailure, replayFailuresNote, replayHistory, type ReplayFailure } from '../history/replay';
import { renameRecipes, renameSteps, type RenameReport } from './upgradeNames';

const refuse = (doc: CadDocument, code: string, message: string, remediation: string, ids: readonly string[] = []): CommandResult => ({
  ...noop(doc, `upgrade_document refused (${code}): ${message}; document unchanged.`),
  error: commandError(code, remediation, ids),
});

const LIST_LIMIT = 8;
const listed = (lines: readonly string[]): string =>
  lines.length <= LIST_LIMIT ? lines.join('; ') : `${lines.slice(0, LIST_LIMIT).join('; ')}; and ${lines.length - LIST_LIMIT} more`;

function replayed(base: CadDocument, history: FeatureStep[], ctx: ExecutionContext): { doc: CadDocument; failures: ReplayFailure[] } {
  const failures: ReplayFailure[] = [];
  const doc = replayHistory(base, history, ctx.registry, undefined, (event) => noteReplayFailure(failures, event));
  return { doc, failures };
}

/** Problems of the renaming itself, or null. */
function renameProblem(doc: CadDocument, report: RenameReport): CommandResult | null {
  if (report.ambiguous.length > 0)
    return refuse(
      doc,
      'UPG_AMBIGUOUS_NAMES',
      `fitted sweeps number their faces differently, so ${report.ambiguous.length} stored name(s) cannot be attributed to one: ${listed(report.ambiguous)}`,
      'Remove or re-pick those names (edit_step_params without them), or keep one fitted sweep per document, then upgrade again.',
    );
  if (report.vanished.length > 0)
    return refuse(
      doc,
      'UPG_NAMES_VANISH',
      `${report.vanished.length} stored edge name(s) lie between two faces the joined layout merges into one (the edge no longer exists): ${listed(report.vanished)}`,
      'Re-pick those edges on the joined layout (edit_step_params on the listed steps) or suppress the steps, then upgrade again.',
    );
  return null;
}

function upgrade(doc: CadDocument, ctx: ExecutionContext): CommandResult {
  const sweeps = Object.values(doc.entities).filter((e): e is SweepEntity => e.kind === 'sweep' && needsFittedFaces(e));
  const marked: CadDocument = { ...doc, sweepFaceLayout: 'joined' };
  if (sweeps.length === 0)
    return {
      document: marked,
      summary:
        "upgrade_document: set sweepFaceLayout 'joined' (no fitted sweep in the document; later fitted sweeps join their ring-edge faces).",
      affected: [],
    };
  const mappings = sweeps.map(sweepFaceMapping);
  if (mappings.some((mapping) => mapping === null))
    return refuse(
      doc,
      'UPG_FIT_FAILED',
      'a fitted sweep has no exact faces to map its names onto',
      'Fix the sweep (check_sweep_loft says why it cannot be fitted), then upgrade again.',
    );
  const mapping = commonMapping(mappings.filter((m): m is FaceMapping => m !== null));
  const identity: RenameReport = { steps: doc.featureHistory, vanished: [], ambiguous: [], renamed: 0 };
  const names = mapping === null ? identity : renameSteps(doc.featureHistory, mapping);
  const recipes = mapping === null ? { recipes: doc.recipes, report: identity } : renameRecipes(doc.recipes, mapping);
  const problem = renameProblem(doc, mergeReports(names, recipes.report));
  if (problem !== null) return problem;
  const history = [...names.steps];
  const refusal = kernelRefusal(doc, history, ctx);
  if (refusal !== null) return refuse(doc, 'UPG_KERNEL_REQUIRED', refusal, 'Retry once the geometry kernel is available.');
  const base: CadDocument = { ...marked, recipes: recipes.recipes };
  const next = replayed(base, history, ctx);
  const missing = Object.keys(doc.entities).filter((id) => next.doc.entities[id] === undefined);
  if (missing.length > 0)
    return refuse(
      doc,
      'UPG_NOT_REGENERABLE',
      `the feature history does not regenerate ${missing.length} entit${missing.length === 1 ? 'y' : 'ies'} (${listed(missing)}), so they cannot be re-fitted`,
      'Upgrade a document whose entities all come from recorded steps.',
      missing,
    );
  const fresh = next.failures.length > 0 ? newFailures(doc, ctx, next.failures) : [];
  if (fresh.length > 0)
    return refuse(
      doc,
      'UPG_REPLAY_FAILED',
      `${fresh.length} step(s) fail on the joined layout${replayFailuresNote(fresh)}`,
      'Re-pick the names of the failing steps on the joined layout (edit_step_params), then upgrade again.',
      fresh.map((failure) => failure.stepId),
    );
  const renamed = names.renamed + recipes.report.renamed;
  const affected = Object.keys(next.doc.entities).filter(
    (id) => sweeps.some((sweep) => sweep.id === id) || next.doc.entities[id] !== doc.entities[id],
  );
  return {
    document: next.doc,
    summary:
      `upgrade_document: ${sweeps.length} fitted sweep(s) re-fitted on the joined layout (${typeof mapping === 'object' && mapping !== null ? `${mapping.lateralFaces} -> ${mapping.joinedFaces} lateral faces each` : 'no face renumbered'}); ` +
      `${renamed} stored name(s) renumbered across ${history.length} step(s).` +
      (ctx.kernel === null ? ' No kernel: names were not verified against exact topology.' : ''),
    affected,
  };
}

const mergeReports = (a: RenameReport, b: RenameReport): RenameReport => ({
  steps: a.steps,
  vanished: [...a.vanished, ...b.vanished],
  ambiguous: [...a.ambiguous, ...b.ambiguous],
  renamed: a.renamed + b.renamed,
});

/** Failures of the upgraded replay that the document's own replay did not already have (a step broken before the upgrade is not its fault). */
function newFailures(doc: CadDocument, ctx: ExecutionContext, failures: readonly ReplayFailure[]): ReplayFailure[] {
  const before = new Set(replayed(doc, doc.featureHistory, ctx).failures.map((failure) => failure.stepId));
  return failures.filter((failure) => !before.has(failure.stepId));
}

export const upgradeDocument = defineCommand({
  name: 'upgrade_document',
  description:
    'Upgrade an OLD document (made before the joined sweep face layout) to the current layout: fitted sweeps (laws, stations, frame modes, rails) then join the 24 ring-edge ' +
    'faces of each run into 2 faces, which makes booleans between sweeps about 4 times faster. Re-fits every fitted sweep by replaying the feature history and ' +
    'renumbers the persistent face / edge names stored in steps (fillet / chamfer / draft / shell / sketch-plane / wrap picks): an old face f<k> becomes the joined face that ' +
    'holds ring edge k. Refuses, leaving the document unchanged and listing them, when a stored edge name lies between two faces that merge (it no longer exists), when two fitted sweeps number ' +
    'their faces differently, or when a step fails after renaming. A document that already uses the joined layout is a no-op. One undoable step. ' +
    'Without an exact kernel a document whose history needs one is refused; with only the mesh kernel the renamed names are not verified against exact topology.',
  annotations: { kernelOptional: true },
  params: z.object({
    to: z
      .enum(['joined-sweep-faces'])
      .optional()
      .describe(
        "Which upgrade to apply. Only 'joined-sweep-faces' exists (the default): fitted sweeps join their ring-edge faces into 2 faces per run chunk.",
      ),
  }),
  run: (doc, _params, ctx): CommandResult => {
    if (doc.sweepFaceLayout === 'joined')
      return noop(doc, 'upgrade_document: already on the joined sweep face layout; nothing to upgrade.');
    return upgrade(doc, ctx ?? currentContext());
  },
});
