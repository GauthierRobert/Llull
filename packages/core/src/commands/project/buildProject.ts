/**
 * build_project: an AI-authored plan (ordered command actions) applied as one transaction. Every step routes through `execute`; steps bind
 * results with `as` and reference them as `$alias` / `$alias[N]`. `onError: "abort"` rolls the whole document back; `validate` is a dry
 * run. `data` carries the per-step report and the final SceneSnapshot.
 */

import type { StepOrigin } from '../../model/stepOrigin';
import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { runInContext } from '../context';
import { MAX_PROJECT_DEPTH } from '../limits';
import { type BuildProjectParams } from './types';
import { rejectPlan } from './resolve';
import { runProject } from './run';
import { PLAN_FIX, planError } from './planErrors';

/** A longer text is cut: the history is a list, not a report. */
const MAX_TITLE_CHARS = 120;
const MAX_REASON_CHARS = 400;

/** The origin of every step of the plan; a plan inside a plan stays part of the outer one. */
function planOrigin(
  origin: StepOrigin,
  doc: CadDocument,
  { title, reason }: { title?: string | undefined; reason?: string | undefined },
): StepOrigin {
  if (origin.plan !== undefined) return origin;
  return {
    ...origin,
    plan: `step-${doc.nextStepNumber ?? 1}`,
    ...(title === undefined ? {} : { title: title.slice(0, MAX_TITLE_CHARS) }),
    ...(reason === undefined ? {} : { reason: reason.slice(0, MAX_REASON_CHARS) }),
  };
}

/**
 * @affects runs an ordered list of commands; affected = union of created/changed ids
 * @invariant onError:'abort' on failure returns the input doc unchanged (full rollback)
 * @failure empty/invalid actions -> no-op, affected:[]; validate:true never mutates
 */
export const buildProject = defineCommand({
  name: 'build_project',
  description:
    'Apply an ordered list of command actions as one project. Each action is one of: (1) { command, params, as? } — plain action; ' +
    '(2) { repeat: { count, as? }, step: { command, params } } — run step N times; ' +
    'count may be a number or expression string. Each iteration exposes $i (0-based) in params expressions. ' +
    '(3) { for_each: { values, as }, step: { command, params } } — iterate over values array (or expression). ' +
    '$as is the current element, $i the index. ' +
    '(4) NESTABLE LOOPS (preferred): { repeat: { count, as? }, actions: [ ...actions ] } runs the body count times ' +
    'with loop variable `as` (default "i", 0-based); { for: { var, from, to, step? }, actions: [...] } runs var from..to inclusive. ' +
    'count/from/to/step are numbers or "=expr" strings (count must be a non-negative integer; at most 1000 iterations per plan); ' +
    'bodies may contain loops. Use the loop variable and document parameters in any "=expr", e.g. ' +
    '"position": ["=r*cos(2*pi*i/n)", "=r*sin(2*pi*i/n)", 80] with parameters n and r. ' +
    'Expressions support + - * / ( ), pi, sin cos tan asin acos atan atan2 sqrt abs floor ceil round trunc sign exp ln log10 pow hypot mod min max. ' +
    'Aliases inside loops interpolate {expr}: "as": "piston{i}" binds $piston0, $piston1, ... (usable later, and as "$piston{i}" in the same body). ' +
    'A top-level loop is recorded as ONE history step that re-expands on replay, so set_parameter on n/r (even the count) regenerates it; ' +
    'entities made by later steps that reference loop-made ids by position may break if the count shrinks. ' +
    'Validation reports issues by path ("step 4 › iter 2 › step 1"). ' +
    'A step may bind its result to an alias with "as"; later steps reference it as "$alias" or "$alias[N]". ' +
    'A param value { "$fromStep": "<alias>", "path": "a.b.0" } is replaced by a copy of the data an EARLIER step bound to that alias returned, ' +
    'read at the dotted path (numeric array indices; path optional = the whole data); an unknown / later alias, a step without data or a missing ' +
    'path refuses the plan (PLAN_FROM_STEP_UNRESOLVED) and the recorded step stores the resolved value: it is a FROZEN copy (editing the source step or a parameter does not reach it; re-run the plan) ' +
    'and strings inside it are taken literally, never read as "$alias" or "=expr" (at most 64 KiB of JSON). ' +
    'A param value { "$literal": v } passes v exactly as written, never read as "$alias", "=expr" or "$fromStep" (an escape for text that looks like one). ' +
    'params values starting with "=" are evaluated as arithmetic expressions against doc.parameters plus $i/$as. ' +
    'onError="abort" (default) rolls the whole document back on the first failing step; "continue" applies what it can. ' +
    'validate=true performs a dry run without changing the document.',
  params: z.object({
    actions: z
      .array(z.unknown())
      .describe(
        'Ordered list of actions. Each item is { command, params?, as? } OR ' +
          '{ repeat: { count, as? }, step: { command, params? } } OR { for_each: { values, as }, step: { command, params? } } OR ' +
          'nestable { repeat: { count, as? } | for: { var, from, to, step? }, actions: [ ...actions ] }. ' +
          'Params values may be "$alias" references, { "$fromStep", "path" } data bindings or "=expr" arithmetic expressions.',
      ),
    onError: z
      .enum(['abort', 'continue'])
      .optional()
      .describe('Failure policy: "abort" (default, full rollback on first failure) or "continue".'),
    title: z
      .string()
      .optional()
      .describe('What the plan does, in a few words for the user, e.g. "Bracket with 4 bolt holes". Shown in the History panel.'),
    reason: z.string().optional().describe('Why, in one sentence: the request or the finding the plan answers. Shown with the title.'),
    validate: z.boolean().optional().describe('When true, dry-run only: validate every step without modifying the document.'),
  }),
  // Each inner step is recorded in featureHistory by `execute`; recording the plan itself too would replay every step twice.
  // Plan files carry descriptive top-level keys (id, status, expected, notes, …); every step's own params stay strict.
  annotations: { metaHistory: true, metadataKeys: true, layerManagement: true },
  run: (doc, params, ctx): CommandResult => {
    if (ctx.projectDepth >= MAX_PROJECT_DEPTH)
      return rejectPlan(
        doc,
        { ok: false, validated: params.validate === true, stepCount: 0, steps: [], failedAt: null },
        `build_project: nesting depth exceeds MAX_PROJECT_DEPTH (${MAX_PROJECT_DEPTH}).`,
        planError(PLAN_FIX.tooDeep, 'actions'),
      );
    const origin = ctx.origin === undefined ? undefined : planOrigin(ctx.origin, doc, params);
    return runInContext({ ...ctx, projectDepth: ctx.projectDepth + 1, ...(origin === undefined ? {} : { origin }) }, () =>
      runProject(doc, params as unknown as BuildProjectParams),
    );
  },
});
