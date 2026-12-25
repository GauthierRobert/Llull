/**
 * Feature-history meta-commands: edit `featureHistory`, then regenerate by replaying it. They carry `annotations.metaHistory` so
 * `execute()` appends no FeatureStep for them.
 */

import type { StepOrigin } from '../../model/stepOrigin';
import type { CadDocument, FeatureStep } from '../../model/types';
import type { ExecutionContext } from '../types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { kernelRefusal } from '../kernelRefusal';
import { runCommand } from '../runCommand';
import { noteReplayFailure, replayFailureError, replayFailuresNote, replayHistory, type ReplayFailure } from './replay';
import { unresolvedExpressionsNote } from './replayStep';
import { changed, noop } from '../noop';
import { clamp } from '../../lib/clamp';

/**
 * Refuse (kernel) or replay `newHistory`; `done` receives "<n> entity|entities".
 * @param mustApplyStepId a user-edited step that must change the document when replayed (a known command that no-ops or throws means its
 *   params are invalid) — otherwise the edit is refused, unless that step itself has an unresolved `=expr` param (another step's does not count)
 */
function regenerateWith(
  doc: CadDocument,
  command: string,
  newHistory: FeatureStep[],
  done: (entityCount: string) => string,
  ctx: ExecutionContext,
  nextStepNumber?: number,
  mustApplyStepId?: string,
  rebindStepId?: string,
): CommandResult {
  const refused = kernelRefusal(doc, newHistory, ctx);
  if (refused !== null) return noop(doc, `${command}: ${refused}`);
  let inertStep: FeatureStep | undefined;
  let inertReason = 'its params are invalid for that command';
  const warnings: string[] = [];
  const brokenDependents: FeatureStep[] = [];
  const pendingSigned: FeatureStep[] = [];
  const failures: ReplayFailure[] = [];
  let warningsSeen = 0;
  let editedStepUnresolved = false;
  let reboundParams: Readonly<Record<string, unknown>> = {};
  const replayed = replayHistory(doc, newHistory, ctx.registry, warnings, (event) => {
    noteReplayFailure(failures, event);
    // The warnings pushed since the previous step are this step's unresolved `=expr` params.
    if (event.step.id === mustApplyStepId && warnings.length > warningsSeen) editedStepUnresolved = true;
    warningsSeen = warnings.length;
    if (!event.inert) {
      // The step runs without the names of its old faces: ask the command once more for those of the new ones, which a replay does not record.
      const rebound = event.step.id === rebindStepId ? ctx.registry(event.step.name) : undefined;
      if (rebound !== undefined) reboundParams = runCommand(rebound, event.before, event.params, ctx).recordExtras ?? {};
      return;
    }
    if (event.step.id === mustApplyStepId) {
      inertStep = event.step;
      // Re-run the step on its pre-state to surface the command's own refusal (schema path, etc.).
      const refuser = ctx.registry(event.step.name);
      const refusal = refuser === undefined ? undefined : runCommand(refuser, event.before, event.params, ctx);
      if (refusal !== undefined && refusal.summary !== '') inertReason = refusal.summary;
    }
    // A step that used to affect entities but now changes nothing lost an input it depended on.
    // A signed act whose record is no longer kept re-applies nothing on purpose (SIG-REPLAY): pending, not a broken dependent.
    else if (event.pending !== undefined) pendingSigned.push(event.step);
    else if ((event.step.affected?.length ?? 0) > 0) brokenDependents.push(event.step);
  });
  // Unresolved =expr params of the edited step are legitimate (the parameter may be defined later); replay_history reports them. Another
  // step's unresolved expression does not excuse an edit that changes nothing.
  if (inertStep !== undefined && !editedStepUnresolved)
    return noop(
      doc,
      `${command}: step '${(inertStep as FeatureStep).id}' (${(inertStep as FeatureStep).name}) changed nothing when replayed — ${inertReason} History unchanged.`,
    );
  const recorded: CadDocument =
    Object.keys(reboundParams).length === 0
      ? replayed
      : {
          ...replayed,
          featureHistory: replayed.featureHistory.map((step) =>
            step.id === rebindStepId ? { ...step, params: { ...(step.params as object), ...reboundParams } } : step,
          ),
        };
  const regenerated = nextStepNumber === undefined ? recorded : { ...recorded, nextStepNumber };
  const count = Object.keys(regenerated.entities).length;
  const brokenNote =
    brokenDependents.length > 0
      ? ` Warning: ${brokenDependents.length} step(s) no longer change the document (a referenced entity or input is gone): ${brokenDependents.map((step) => `${step.id} (${step.name})`).join(', ')}.`
      : '';
  const pendingNote =
    pendingSigned.length > 0
      ? ` Note: ${pendingSigned.length} signed step(s) re-applied nothing (their signed record is no longer kept) and stay pending until a human signs again: ${pendingSigned.map((step) => `${step.id} (${step.name})`).join(', ')}.`
      : '';
  const error = replayFailureError(failures);
  return {
    ...changed(
      regenerated,
      `${command}: ${done(`${count} ${count === 1 ? 'entity' : 'entities'}`)}${brokenNote}${pendingNote}${replayFailuresNote(failures)}`,
      regenerated.order,
    ),
    ...(pendingSigned.length > 0 ? { data: { notReapplied: pendingSigned.map((step) => step.id) } } : {}),
    ...(error ? { error } : {}),
  };
}

/** Locate `stepId`, let `edit` build the new history (or a no-op message), then regenerate. */
function editStep(
  doc: CadDocument,
  command: string,
  stepId: string,
  edit: (
    idx: number,
    step: FeatureStep,
  ) =>
    | string
    | {
        history: FeatureStep[];
        done: (entityCount: string) => string;
        mustApplyStepId?: string | undefined;
        rebindStepId?: string | undefined;
      },
  ctx: ExecutionContext,
): CommandResult {
  const idx = doc.featureHistory.findIndex((s) => s.id === stepId);
  const step = doc.featureHistory[idx];
  if (!step) return noop(doc, `${command}: step '${stepId}' not found in featureHistory.`);
  const edited = edit(idx, step);
  if (typeof edited === 'string') return noop(doc, `${command}: ${edited}`);
  return regenerateWith(doc, command, edited.history, edited.done, ctx, undefined, edited.mustApplyStepId, edited.rebindStepId);
}

/**
 * @affects regenerates all entities from the featureHistory list
 * @invariant featureHistory is preserved unchanged; entities are re-evaluated
 * @failure empty history -> returns doc unchanged, affected:[]
 */
export const replayHistoryCommand = defineCommand({
  name: 'replay_history',
  description:
    'Recompute the document from scratch by replaying all non-suppressed steps in ' +
    'featureHistory in order. Use after manually editing the history list or to ' +
    'verify the document is consistent with its feature recipe.',
  params: z.object({}),
  annotations: { metaHistory: true, idempotent: true },
  run: (doc, _params, ctx): CommandResult => {
    if (doc.featureHistory.length === 0) return noop(doc, 'replay_history: featureHistory is empty — nothing to replay.');
    const warnings: string[] = [];
    const refused = kernelRefusal(doc, doc.featureHistory, ctx);
    if (refused !== null) return noop(doc, `replay_history: ${refused}`);
    const failures: ReplayFailure[] = [];
    const regenerated = replayHistory(doc, doc.featureHistory, ctx.registry, warnings, (event) => noteReplayFailure(failures, event));
    const count = Object.keys(regenerated.entities).length;
    const error = replayFailureError(failures);
    return {
      ...changed(
        regenerated,
        `replay_history: replayed ${doc.featureHistory.length} step(s); ${count} ${count === 1 ? 'entity' : 'entities'} in document.${unresolvedExpressionsNote(warnings)}${replayFailuresNote(failures)}`,
        regenerated.order,
      ),
      ...(error ? { error } : {}),
    };
  },
});

/**
 * @affects toggles suppressed flag on a FeatureStep then regenerates the document
 * @invariant featureHistory length is unchanged
 * @failure unknown stepId -> no-op, affected:[]
 */
export const setStepSuppressed = defineCommand({
  name: 'set_step_suppressed',
  description:
    'Toggle the suppressed flag of a feature history step by its stepId. ' +
    'A suppressed step is skipped during replay, effectively hiding its contribution ' +
    'without deleting it. The document is regenerated after the flag is changed.',
  params: z.object({
    stepId: z.string().describe('Id of the FeatureStep to suppress or un-suppress (from doc.featureHistory[*].id).'),
    suppressed: z.boolean().describe('true to suppress (skip during replay), false to restore.'),
  }),
  annotations: { metaHistory: true, idempotent: true },
  run: (doc, { stepId, suppressed }, ctx): CommandResult =>
    editStep(
      doc,
      'set_step_suppressed',
      stepId,
      (idx, step) => ({
        history: doc.featureHistory.map((s, i) => (i === idx ? { ...step, suppressed } : s)),
        done: (n) => `step '${stepId}' suppressed=${String(suppressed)}; regenerated ${n}.`,
      }),
      ctx,
    ),
});

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** `next` without the `faceNames` recorded for the old `target` when only the target was edited: they name the faces it left, and would win over the new points. */
function withoutStaleFaceNames(old: unknown, next: unknown): unknown {
  if (!isRecord(old) || !isRecord(next) || old['target'] === undefined || next['faceNames'] === undefined) return next;
  const same = (key: string): boolean => JSON.stringify(old[key]) === JSON.stringify(next[key]);
  if (same('target') || !same('faceNames')) return next;
  const { faceNames: _stale, ...rest } = next;
  return rest;
}

/** `step` with `params` the user wrote: nothing in them is a `$fromStep` bound value any more, so `literalPaths` goes. */
function withParams(step: FeatureStep, params: unknown, edited: StepOrigin | undefined): FeatureStep {
  const { literalPaths: _bound, ...rest } = step;
  return { ...rest, params: withoutStaleFaceNames(step.params, params), ...(edited === undefined ? {} : { edited }) };
}

/**
 * @affects replaces params of a FeatureStep then regenerates the document
 * @invariant featureHistory length is unchanged; step name is unchanged
 * @invariant a step whose `target` changed drops the `faceNames` recorded for the old target; they are looked up again
 * @failure unknown stepId -> no-op, affected:[]
 */
export const editStepParams = defineCommand({
  name: 'edit_step_params',
  description:
    'Replace the params of a feature history step by its stepId, then regenerate ' +
    'the document by replaying featureHistory. Use to parametrically edit a past ' +
    'operation (e.g. change the size of a box created earlier).',
  params: z.object({
    stepId: z.string().describe('Id of the FeatureStep whose params are to be replaced (from doc.featureHistory[*].id).'),
    params: z
      .looseObject({})
      .describe(
        'New params object for the step. Must be compatible with the command named in the step ' +
          '(i.e. a valid params object for step.name). The document is regenerated after replacement.',
      ),
  }),
  annotations: { metaHistory: true, idempotent: true },
  run: (doc, { stepId, params: newParams }, ctx): CommandResult =>
    editStep(
      doc,
      'edit_step_params',
      stepId,
      (idx, step) => ({
        history: doc.featureHistory.map((s, i) => (i === idx ? withParams(step, newParams, ctx.origin) : s)),
        rebindStepId: withoutStaleFaceNames(step.params, newParams) === newParams ? undefined : stepId,
        done: (n) => `step '${stepId}' params updated; regenerated ${n}.`,
        mustApplyStepId: step.suppressed ? undefined : stepId,
      }),
      ctx,
    ),
});

/**
 * @affects moves a FeatureStep to a new index then regenerates the document
 * @invariant featureHistory length is unchanged
 * @failure unknown stepId -> no-op, affected:[]
 */
export const reorderStep = defineCommand({
  name: 'reorder_step',
  description:
    'Move a feature history step to a new position (0-based index) in the featureHistory ' +
    'list, then regenerate the document. Use to change the order in which operations are applied.',
  params: z.object({
    stepId: z.string().describe('Id of the FeatureStep to move (from doc.featureHistory[*].id).'),
    newIndex: z
      .number()
      .int()
      .describe(
        'Zero-based target index in featureHistory. Must be an integer; clamped to [0, history.length-1]. ' +
          'Moving to the same index is a no-op.',
      ),
  }),
  annotations: { metaHistory: true, idempotent: true },
  run: (doc, { stepId, newIndex }, ctx): CommandResult =>
    editStep(
      doc,
      'reorder_step',
      stepId,
      (idx, step) => {
        const clamped = clamp(newIndex, 0, doc.featureHistory.length - 1);
        if (clamped === idx) return `step '${stepId}' is already at index ${idx}.`;
        const without = doc.featureHistory.filter((_, i) => i !== idx);
        return {
          history: [...without.slice(0, clamped), step, ...without.slice(clamped)],
          done: (n) => `step '${stepId}' moved from index ${idx} to ${clamped}; regenerated ${n}.`,
        };
      },
      ctx,
    ),
});

/**
 * @affects removes a FeatureStep from featureHistory then regenerates the document
 * @invariant featureHistory length decreases by 1
 * @failure unknown stepId -> no-op, affected:[]
 */
export const deleteStep = defineCommand({
  name: 'delete_step',
  description:
    'Permanently remove a feature history step by its stepId from featureHistory, ' +
    'then regenerate the document. Unlike set_step_suppressed, this cannot be undone ' +
    'through the history API (use undo/redo stack instead).',
  params: z.object({ stepId: z.string().describe('Id of the FeatureStep to delete (from doc.featureHistory[*].id).') }),
  annotations: { metaHistory: true, destructive: true },
  run: (doc, { stepId }, ctx): CommandResult =>
    editStep(
      doc,
      'delete_step',
      stepId,
      () => ({ history: doc.featureHistory.filter((s) => s.id !== stepId), done: (n) => `step '${stepId}' deleted; regenerated ${n}.` }),
      ctx,
    ),
});

/**
 * @affects splices a new FeatureStep into featureHistory then regenerates the document
 * @invariant featureHistory length increases by 1
 * @failure afterStepId provided but not found -> no-op, affected:[]
 */
export const insertStep = defineCommand({
  name: 'insert_step',
  description:
    'Splice a new feature history step into featureHistory immediately after the step ' +
    'with id afterStepId, then regenerate the document. If afterStepId is omitted the ' +
    'step is appended at the end. The new step is always active (suppressed=false).',
  params: z.object({
    afterStepId: z
      .string()
      .optional()
      .describe(
        'Id of the existing FeatureStep after which to insert the new step. ' +
          'If omitted, the new step is appended at the end of featureHistory.',
      ),
    name: z
      .string()
      .describe(
        'Registry command name (snake_case) for the new step, e.g. "add_box". ' +
          'Must be a known command name; unknown names are stored but skipped during replay.',
      ),
    params: z.looseObject({}).describe('Params object for the command named in `name`. Must be compatible with that command.'),
    label: z.string().optional().describe('Optional human/AI-readable label for this step, e.g. "Base plate".'),
  }),
  annotations: { metaHistory: true },
  run: (doc, { afterStepId, name: cmdName, params: stepParams, label }, ctx): CommandResult => {
    const insertIdx = afterStepId === undefined ? doc.featureHistory.length - 1 : doc.featureHistory.findIndex((s) => s.id === afterStepId);
    if (afterStepId !== undefined && insertIdx === -1)
      return noop(doc, `insert_step: afterStepId '${afterStepId}' not found in featureHistory.`);
    const stepNumber = doc.nextStepNumber ?? 1;
    const newStep: FeatureStep = {
      id: `step-${stepNumber}`,
      name: cmdName,
      params: stepParams,
      suppressed: false,
      ...(ctx.origin === undefined ? {} : { origin: ctx.origin }),
      ...(label !== undefined ? { label } : {}),
    };
    const newHistory = [...doc.featureHistory.slice(0, insertIdx + 1), newStep, ...doc.featureHistory.slice(insertIdx + 1)];
    return regenerateWith(
      doc,
      'insert_step',
      newHistory,
      (n) => `step '${newStep.id}' (${cmdName}) inserted; regenerated ${n}.`,
      ctx,
      stepNumber + 1,
      newStep.id,
    );
  },
});
