/**
 * @affects sets `sweepFaceLayout: 'joined'`, renumbers the persistent face / edge names stored in feature steps that were picked on a fitted sweep, re-fits every
 *   fitted sweep by replaying the history; entities of fitted sweeps and of the steps whose names changed are affected (by content)
 * @invariant a history meta-command (like `edit_step_params`): NO step is recorded, because it rewrites earlier steps and the marker is a document fact (a recorded
 *   step could be suppressed or deleted without undoing either); undo is the store's snapshot restore; the history keeps its step ids
 * @invariant kernel-optional: a document with no stored name to renumber upgrades with no kernel (replay needs one only when a live step does); renumbering a stored name
 *   needs an exact kernel that names faces, because the mapping is then checked geometrically (`layoutMismatches`: areas, cap normals, seam midpoints)
 * @invariant names picked on a body that is not a fitted sweep are never touched; names picked on a body derived from a sweep are refused (its topology renumbers)
 * @failure already joined -> no-op, affected:[]; any of: UPG_FIT_FAILED, UPG_RECIPE_NAMES, UPG_DERIVED_NAMES, UPG_NAMES_VANISH (an edge between two old faces of one joined face),
 *   UPG_KERNEL_REQUIRED, UPG_NAME_MISMATCH, UPG_REPLAY_FAILED (a step breaks on the joined layout), UPG_NOT_REGENERABLE -> refused, document unchanged, summary lists them;
 *   a released PLM revision whose definition would change -> PLM_LOCKED (guard)
 */

import type { CadDocument, Entity, FeatureStep, SweepEntity } from '../../model/types';
import type { GeometryKernel, ShapeTopology } from '../../geometry/kernel';
import { layoutMismatches, orderUnpinned, sweepFaceMapping, type FaceMapping } from '../../geometry/naming/sweepLayoutNames';
import { operandRecipe } from '../../geometry/operandRecipe';
import { needsFittedFaces } from '../../geometry/sweepEval/realisation';
import { appendAll } from '../../lib/appendAll';
import { currentContext } from '../context';
import { kernelRefusal } from '../kernelRefusal';
import { defineCommand, z } from '../schema';
import { commandError, noop } from '../noop';
import type { CommandResult, ExecutionContext } from '../types';
import { noteReplayFailure, replayFailuresNote, replayHistory, type ReplayFailure } from '../history/replay';
import {
  pickedEntityIds,
  planNameHolders,
  recipeNameHolders,
  renameSteps,
  faceNamesOf,
  type RenameReport,
  type StepTarget,
} from './upgradeNames';

const refuse = (doc: CadDocument, code: string, message: string, remediation: string, ids: readonly string[] = []): CommandResult => ({
  ...noop(doc, `upgrade_document refused (${code}): ${message}; document unchanged.`),
  error: commandError(code, remediation, ids),
});

const LIST_LIMIT = 8;
const listed = (lines: readonly string[]): string =>
  lines.length <= LIST_LIMIT ? lines.join('; ') : `${lines.slice(0, LIST_LIMIT).join('; ')}; and ${lines.length - LIST_LIMIT} more`;

interface Replay {
  readonly doc: CadDocument;
  readonly failures: ReplayFailure[];
  /** The document each step ran on. */
  readonly before: ReadonlyMap<string, CadDocument>;
  /** The params each step ran with (ids remapped, `=expr` resolved). */
  readonly params: ReadonlyMap<string, unknown>;
  /** The document each step left behind. */
  readonly after: ReadonlyMap<string, CadDocument>;
}

function replayed(base: CadDocument, history: FeatureStep[], ctx: ExecutionContext): Replay {
  const failures: ReplayFailure[] = [];
  const before = new Map<string, CadDocument>();
  const params = new Map<string, unknown>();
  const after = new Map<string, CadDocument>();
  const doc = replayHistory(base, history, ctx.registry, undefined, (event) => {
    before.set(event.step.id, event.before);
    params.set(event.step.id, event.params);
    after.set(event.step.id, event.after);
    noteReplayFailure(failures, event);
  });
  return { doc, failures, before, params, after };
}

/** True when a leaf of the recipe `value` is a sweep entity: the body is derived from a sweep. */
function holdsSweep(value: unknown, depth = 0): boolean {
  if (depth > 64 || typeof value !== 'object' || value === null) return false;
  if (Array.isArray(value)) return typeof value[0] === 'object' && value.some((item) => holdsSweep(item, depth + 1));
  const record = value as Record<string, unknown>;
  return record['kind'] === 'sweep' || Object.values(record).some((item) => holdsSweep(item, depth + 1));
}

const derivesFromSweep = (entity: Entity): boolean => entity.kind === 'mesh' && entity.brep !== undefined && holdsSweep(entity.brep);

/** What the names of `step` were picked on, as of the document the step ran on (an entity consumed by a later step is still there). */
function targetOf(
  step: FeatureStep,
  before: CadDocument | undefined,
  mappingOf: (sweep: SweepEntity) => FaceMapping | undefined,
): StepTarget {
  const picked = pickedEntityIds(step).flatMap((id) => {
    const entity = before?.entities[id];
    return entity === undefined ? [] : [entity];
  });
  const sweeps = picked.filter((entity): entity is SweepEntity => entity.kind === 'sweep' && needsFittedFaces(entity));
  if (picked.length > 1 && (sweeps.length > 0 || picked.some(derivesFromSweep))) return { kind: 'derived' };
  const [sweep] = sweeps;
  const mapping = sweep === undefined ? undefined : mappingOf(sweep);
  if (sweep !== undefined && mapping !== undefined) return { kind: 'sweep', entity: sweep, mapping };
  return picked.some(derivesFromSweep) ? { kind: 'derived' } : null;
}

/** Problems of the renaming itself, or null. */
function renameProblem(doc: CadDocument, report: RenameReport): CommandResult | null {
  if (report.derived.length > 0)
    return refuse(
      doc,
      'UPG_DERIVED_NAMES',
      `${report.derived.length} stored name(s) were picked on a body derived from a sweep (a boolean, blend or fillet result), whose faces renumber with the sweep's: ${listed(report.derived)}`,
      'Re-pick those names after the upgrade: remove them (edit_step_params) so the step picks by index / position, upgrade, then re-record them.',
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

function topologyOf(kernel: GeometryKernel, entity: Entity): ShapeTopology | null {
  const shape = kernel.evaluate(operandRecipe(kernel, entity));
  return shape === null ? null : kernel.topology(shape);
}

/** Refusal when the renumbered names cannot be checked geometrically on an exact kernel that names faces, or the check fails; null when they hold. */
function nameCheckProblem(doc: CadDocument, report: RenameReport, ctx: ExecutionContext): CommandResult | null {
  if (report.renamed === 0) return null;
  const needs = (why: string): CommandResult =>
    refuse(
      doc,
      'UPG_KERNEL_REQUIRED',
      `${report.renamed} stored name(s) would be renumbered and ${why}`,
      'Retry with the native exact kernel (llull --kernel occt-native), or remove the stored names (edit_step_params) and upgrade.',
    );
  if (ctx.kernel === null) return needs('there is no geometry kernel to check the mapping against exact topology');
  for (const [entity, mapping] of report.sweeps) {
    const before = topologyOf(ctx.kernel, entity);
    const after = topologyOf(ctx.kernel, { ...entity, faceLayout: 'joined' });
    const problems = before === null || after === null ? null : layoutMismatches(before, after, mapping);
    if (problems === null)
      return needs(`the kernel does not name the faces of sweep '${entity.id}' (the mesh kernel keeps no persistent names)`);
    if (problems.length > 0)
      return refuse(
        doc,
        'UPG_NAME_MISMATCH',
        `the old and joined faces of sweep '${entity.id}' do not correspond as assumed: ${listed(problems)}`,
        'The kernel numbers this sweep differently than assumed: remove the stored names (edit_step_params) and re-pick them after the upgrade.',
        [entity.id],
      );
    if (before !== null && after !== null && orderUnpinned(before, after, mapping))
      return refuse(
        doc,
        'UPG_NAMES_UNVERIFIABLE',
        `sweep '${entity.id}' has no cap and interchangeable joined faces, so the kernel's topology cannot say which joined face an old face went to; ${report.renamed} stored name(s) on it could silently map to the opposite half`,
        'Remove the stored names on this sweep (edit_step_params) and re-pick them after the upgrade.',
        [entity.id],
      );
  }
  return null;
}

/** Failures of the upgraded replay that the document's own replay did not already have (a step broken before the upgrade is not its fault). */
const newFailures = (before: Replay, failures: readonly ReplayFailure[]): ReplayFailure[] => {
  const known = new Set(before.failures.map((failure) => failure.stepId));
  return failures.filter((failure) => !known.has(failure.stepId));
};

/** Every fitted sweep state seen while the history ran (a sweep a fillet consumed is gone from the final document), one object per distinct content. */
function sweepStates(documents: Iterable<CadDocument>): SweepEntity[] {
  const byContent = new Map<string, SweepEntity>();
  const seen = new Set<Entity>();
  for (const document of documents)
    for (const entity of Object.values(document.entities))
      if (entity.kind === 'sweep' && !seen.has(entity) && needsFittedFaces(entity)) {
        seen.add(entity);
        const key = JSON.stringify(entity);
        if (!byContent.has(key)) byContent.set(key, entity);
      }
  return [...byContent.values()];
}

/** Suppressed steps that hold face names picked on a sweep (or a body derived from one), attributed through the state at their position in the old replay. */
function suppressedSweepNames(doc: CadDocument, old: Replay, mappingOf: (sweep: SweepEntity) => FaceMapping | undefined): string[] {
  const lines: string[] = [];
  doc.featureHistory.forEach((step, at) => {
    const names = step.suppressed === true ? faceNamesOf(step) : [];
    if (names.length === 0) return;
    const earlier = doc.featureHistory
      .slice(0, at)
      .reverse()
      .find((candidate) => old.after.has(candidate.id));
    const state = earlier === undefined ? undefined : old.after.get(earlier.id);
    if (targetOf(step, state, mappingOf) !== null)
      appendAll(
        lines,
        names.map((name) => `${step.id} (${step.name}): ${name}`),
      );
  });
  return lines;
}

const markerOnly = (marked: CadDocument, why: string): CommandResult => ({
  document: marked,
  summary: `upgrade_document: set sweepFaceLayout 'joined' (${why}; later fitted sweeps join their ring-edge faces).`,
  affected: [],
});

function upgrade(doc: CadDocument, ctx: ExecutionContext): CommandResult {
  const marked: CadDocument = { ...doc, sweepFaceLayout: 'joined' };
  // A sweep a fillet or coil consumed is not in the final document, and any command may make one: without a stored face name anywhere there is nothing to
  // attribute, so only then (and with no sweep left) can the replay be skipped.
  const stored = [...doc.featureHistory.flatMap(faceNamesOf), ...planNameHolders(doc.featureHistory), ...recipeNameHolders(doc.recipes)];
  if (stored.length === 0 && !Object.values(doc.entities).some((e) => e.kind === 'sweep'))
    return markerOnly(marked, 'no stored face name and no sweep');
  const holders = [...recipeNameHolders(doc.recipes)];
  if (holders.length > 0)
    return refuse(
      doc,
      'UPG_RECIPE_NAMES',
      `${holders.length} recipe step(s) hold persistent face names, which belong to the recipe's own entities and cannot be attributed to a sweep: ${listed(holders)}`,
      'Remove those names from the recipe steps (or delete the recipe), then upgrade again.',
    );
  const refusal = kernelRefusal(doc, doc.featureHistory, ctx);
  if (refusal !== null) return refuse(doc, 'UPG_KERNEL_REQUIRED', refusal, 'Retry once the geometry kernel is available.');
  const old = replayed(doc, doc.featureHistory, ctx);
  const sweeps = sweepStates([doc, ...old.before.values()]);
  if (sweeps.length === 0) return markerOnly(marked, 'no fitted sweep in the document or its history');
  const plans = planNameHolders(doc.featureHistory);
  if (plans.length > 0)
    return refuse(
      doc,
      'UPG_PLAN_NAMES',
      `${plans.length} plan action(s) (a build_project step, e.g. from squash_steps) hold persistent face names, which are not rewritten inside a plan: ${listed(plans)}`,
      'Remove those names from the plan (edit_step_params) or undo the squash, then upgrade again.',
    );
  const mappings = new Map<SweepEntity, FaceMapping>();
  for (const sweep of sweeps) {
    const mapping = sweepFaceMapping(sweep);
    if (mapping === null)
      return refuse(
        doc,
        'UPG_FIT_FAILED',
        `fitted sweep '${sweep.id}' has no exact faces to map its names onto`,
        'Fix the sweep (check_sweep_loft says why it cannot be fitted), then upgrade again.',
        [sweep.id],
      );
    mappings.set(sweep, mapping);
  }
  const canonical = new Map(sweeps.map((sweep) => [JSON.stringify(sweep), sweep]));
  const canonicalOf = (sweep: SweepEntity): SweepEntity => (mappings.has(sweep) ? sweep : (canonical.get(JSON.stringify(sweep)) ?? sweep));
  const mappingOf = (sweep: SweepEntity): FaceMapping | undefined => mappings.get(canonicalOf(sweep));
  const unattributable = suppressedSweepNames(doc, old, mappingOf);
  if (unattributable.length > 0)
    return refuse(
      doc,
      'UPG_SUPPRESSED_NAMES',
      `${unattributable.length} suppressed step(s) hold persistent face names picked on a sweep (or a body derived from one), which a replay skips, so they cannot be renumbered: ${listed(unattributable)}`,
      'Unsuppress the steps (set_step_suppressed) and upgrade again, or remove their names (edit_step_params).',
    );
  const report = renameSteps(doc.featureHistory, (step) => {
    const target = targetOf({ ...step, params: old.params.get(step.id) ?? step.params }, old.before.get(step.id), mappingOf);
    return target?.kind === 'sweep' ? { ...target, entity: canonicalOf(target.entity) } : target;
  });
  const problem = renameProblem(doc, report) ?? nameCheckProblem(doc, report, ctx);
  if (problem !== null) return problem;
  const next = replayed(marked, [...report.steps], ctx);
  const missing = Object.keys(doc.entities).filter((id) => next.doc.entities[id] === undefined);
  if (missing.length > 0)
    return refuse(
      doc,
      'UPG_NOT_REGENERABLE',
      `the feature history does not regenerate ${missing.length} entit${missing.length === 1 ? 'y' : 'ies'} (${listed(missing)}), so they cannot be re-fitted`,
      'Upgrade a document whose entities all come from recorded steps.',
      missing,
    );
  const fresh = newFailures(old, next.failures);
  if (fresh.length > 0)
    return refuse(
      doc,
      'UPG_REPLAY_FAILED',
      `${fresh.length} step(s) fail on the joined layout${replayFailuresNote(fresh)}`,
      'Re-pick the names of the failing steps on the joined layout (edit_step_params), then upgrade again.',
      fresh.map((failure) => failure.stepId),
    );
  const touched = new Set([
    ...sweeps.map((sweep) => sweep.id),
    ...report.steps.flatMap((step, at) => (step === doc.featureHistory[at] ? [] : (step.affected ?? []))),
  ]);
  const affected = [...touched].filter(
    (id) => next.doc.entities[id] !== undefined && JSON.stringify(next.doc.entities[id]) !== JSON.stringify(doc.entities[id]),
  );
  return {
    document: next.doc,
    summary:
      `upgrade_document: ${sweeps.length} fitted sweep(s) re-fitted on the joined layout; ${report.renamed} stored name(s) renumbered across ` +
      `${report.rewrittenSteps} step(s) (names on bodies that are not sweeps untouched); no step recorded.`,
    affected,
  };
}

export const upgradeDocument = defineCommand({
  name: 'upgrade_document',
  description:
    'Upgrade an OLD document (made before the joined sweep face layout) to the current layout: fitted sweeps (laws, stations, frame modes, rails) then join the 24 ring-edge ' +
    'faces of each run into 2 faces, which makes booleans between sweeps about 4 times faster. Re-fits every fitted sweep by replaying the feature history and ' +
    'renumbers the persistent face / edge names stored in steps that were picked on a sweep (fillet / chamfer / draft / face operations, sketch planes, wraps): an old face f<k> becomes ' +
    'the joined face that holds ring edge k; names picked on any other body are left alone. Renumbering a stored name needs the exact native kernel (it checks the mapping on the real faces); ' +
    'a document with no stored name upgrades without one. Refuses, leaving the document unchanged and listing them, when a stored edge name lies between two faces that merge (it no longer exists), ' +
    'when a name was picked on a body derived from a sweep, when the kernel numbers the faces differently than assumed, or when a step fails after renaming. ' +
    'A document that already uses the joined layout is a no-op. Records no step (it is a history meta-command like edit_step_params); one undoable change.',
  annotations: { kernelOptional: true, metaHistory: true },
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
