/**
 * The single replay-step runner shared by `replayHistory` (history.ts) and recipe instantiation (recipes.ts): resolve `=expr` params, remap
 * stale ids, run, extend the id map.
 */

import type { CadDocument, FeatureStep } from '../../model/types';
import { stepIdSource, stepKeyOf } from '../../lib/id';
import { runInContext } from '../context';
import { runCommand } from '../runCommand';
import { applyReconcile } from '../../plugins/host';
import type { ExecutionContext } from '../types';
import type { CommandDefinition, CommandResult } from '../types';
import { buildParamEnv, extendIdMap, remapIds, resolveStepParams } from './regenerate';

/** The subtrees of a step's params that are data (`FeatureStep.literalPaths`), or undefined. */
export function literalPathSet(step: FeatureStep): ReadonlySet<string> | undefined {
  return step.literalPaths === undefined ? undefined : new Set(step.literalPaths);
}

/**
 * Params a recorded `step` receives when replayed on `doc`: `=expr` resolved against `doc.parameters` (failures pushed to `warnings` as
 * `<warningLabel> '<name>' param ...`), then ids remapped through `idMap`.
 */
export function resolveStepForReplay(
  step: FeatureStep,
  doc: CadDocument,
  idMap: ReadonlyMap<string, string>,
  warnings: string[] | undefined,
  warningLabel: string,
): unknown {
  // A recorded plan (loop) resolves its own `=expr` per iteration, with its loop variables.
  if (step.name === 'build_project') return remapIds(step.params, idMap);
  const literal = literalPathSet(step);
  const { resolved, errors } = resolveStepParams(step.params, buildParamEnv(doc.parameters), literal);
  for (const e of errors) warnings?.push(`${warningLabel} '${step.name}' param '${e.path}': ${e.expression} — ${e.reason}`);
  return remapIds(resolved, idMap, literal);
}

/** Summary suffix listing the `warnings` collected by `resolveStepForReplay`; empty when none. */
export function unresolvedExpressionsNote(warnings: readonly string[]): string {
  return warnings.length > 0 ? ` Unresolved expressions (${warnings.length}): ${warnings.join('; ')}.` : '';
}

/** Recorded params without the top-level keys `cmd` does not declare: steps saved while unknown keys were tolerated must still replay. */
function withoutUnknownKeys(cmd: CommandDefinition<unknown>, params: unknown): unknown {
  if (typeof params !== 'object' || params === null || Array.isArray(params)) return params;
  const known = cmd.paramsSchema.properties;
  return Object.fromEntries(Object.entries(params).filter(([key]) => key in known));
}

/**
 * Run `cmd` for a replayed `step`; a throw yields `null` (step skipped). On success the id map
 * is extended by zipping the step's recorded `affected` with the result's.
 *
 * @param scopeIds true ⇒ ids are minted from the step's own scope (history replay); false ⇒ the
 *   caller's context is used unchanged (recipes mint from the enclosing `instantiate_recipe` step)
 * @invariant `replaying` (default false, fail-closed) is true ONLY for the history replay (`replayHistory`): it lets a human act honour its recorded confirmation; any other caller (recipes) clears an inherited flag
 * @invariant never throws; unknown top-level params are dropped (fresh calls through `execute` reject them)
 */
export function runReplayStep(
  cmd: CommandDefinition<unknown>,
  step: FeatureStep,
  doc: CadDocument,
  params: unknown,
  idMap: Map<string, string>,
  context: ExecutionContext,
  scopeIds: boolean,
  replaying = false,
): CommandResult | null {
  try {
    const recorded = withoutUnknownKeys(cmd, params);
    let result: CommandResult;
    const { replaying: _inherited, ...plain } = context;
    const base: ExecutionContext = replaying ? { ...plain, replaying: true } : plain;
    if (scopeIds) {
      const stepKey = stepKeyOf(step.id);
      const stepContext: ExecutionContext = { ...base, ids: stepIdSource(stepKey), stepKey };
      result = runInContext(stepContext, () => runCommand(cmd, doc, recorded, stepContext));
    } else {
      result = runInContext(base, () => runCommand(cmd, doc, recorded, base));
    }
    result = applyReconcile(doc, result, context.kernel);
    extendIdMap(idMap, step.affected, result.affected);
    return result;
  } catch {
    return null;
  }
}
