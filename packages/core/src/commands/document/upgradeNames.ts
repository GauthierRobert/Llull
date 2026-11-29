/**
 * Name rewriting of `upgrade_document`: the persistent face / edge names stored in feature steps, renumbered to the joined sweep layout.
 * @invariant a step is rewritten only when the entity it picked on IS a fitted sweep (`f<k>` is the kernel's fallback name of ANY unnamed face, so a body that is not
 *   a sweep keeps its names); a step on a body derived from a sweep (its topology renumbers with the sweep's) is listed, never rewritten
 * @invariant names are read only at the paths of `upgradeNameTable` (per command); ids, display names and unrelated `names` are never touched
 */

import type { CadDocument, FeatureStep, SweepEntity } from '../../model/types';
import { type FaceMapping, renameFaceNames } from '../../geometry/naming/sweepLayoutNames';
import { mapStringsAt, nameSpecOf, stringsAt } from './upgradeNameTable';

/** What a step's names were picked on. */
export type StepTarget =
  | { readonly kind: 'sweep'; readonly entity: SweepEntity; readonly mapping: FaceMapping }
  | { readonly kind: 'derived' }
  | null;

export interface RenameReport {
  readonly steps: readonly FeatureStep[];
  /** `<step id> (<command>): <edge>`: edges between two old faces of one joined face. */
  readonly vanished: readonly string[];
  /** `<step id> (<command>): <name>`: names picked on a body derived from a sweep. */
  readonly derived: readonly string[];
  /** Number of names rewritten. */
  readonly renamed: number;
  /** Number of steps whose params changed. */
  readonly rewrittenSteps: number;
  /** The distinct sweep states (as of the step) whose names were rewritten. */
  readonly sweeps: ReadonlyMap<SweepEntity, FaceMapping>;
}

const FACE_TOKEN = /(?<![\w.:-])f\d+(?![\w.-])/;
const NAME_LIKE = /^\S+$/;
const isFaceName = (text: string): boolean => NAME_LIKE.test(text) && FACE_TOKEN.test(text);

/** The persistent names of `step` that carry a bare `f<k>` token. */
export function faceNamesOf(step: FeatureStep): string[] {
  const spec = nameSpecOf(step.name);
  return spec === undefined ? [] : stringsAt(step.params, spec.names).filter(isFaceName);
}

/** Ids of the entities `step` picked on (from its table entry). */
export function pickedEntityIds(step: FeatureStep): string[] {
  const spec = nameSpecOf(step.name);
  return spec === undefined ? [] : stringsAt(step.params, spec.entity);
}

/** Names of `steps` renumbered; `targetOf` says what each step's names were picked on. */
export function renameSteps(steps: readonly FeatureStep[], targetOf: (step: FeatureStep) => StepTarget): RenameReport {
  const vanished: string[] = [];
  const derived: string[] = [];
  const sweeps = new Map<SweepEntity, FaceMapping>();
  let rewrittenSteps = 0;
  let renamed = 0;
  const rewritten = steps.map((step) => {
    const names = faceNamesOf(step);
    const spec = nameSpecOf(step.name);
    if (names.length === 0 || spec === undefined) return step;
    const label = `${step.id} (${step.name})`;
    const target = targetOf(step);
    if (target === null) return step;
    if (target.kind === 'derived') {
      for (const name of names) derived.push(`${label}: ${name}`);
      return step;
    }
    sweeps.set(target.entity, target.mapping);
    const before = renamed;
    const params = mapStringsAt(step.params, spec.names, (text) => {
      if (!isFaceName(text)) return text;
      const result = renameFaceNames(text, target.mapping);
      for (const seam of result.vanished) vanished.push(`${label}: ${seam} (in ${text})`);
      if (result.text !== text) renamed += 1;
      return result.text;
    });
    if (renamed !== before) rewrittenSteps += 1;
    return { ...step, params };
  });
  return { steps: rewritten, vanished, derived, renamed, rewrittenSteps, sweeps };
}

/** `<label>: <command> <name>` for every action of a recorded plan (`build_project`, nested loops included) that is a table command holding a face name. */
function planActionNames(node: unknown, label: string, depth = 0): string[] {
  if (depth > 16 || typeof node !== 'object' || node === null) return [];
  if (Array.isArray(node)) return node.flatMap((item) => planActionNames(item, label, depth + 1));
  const record = node as Record<string, unknown>;
  const own =
    typeof record['command'] === 'string'
      ? faceNamesOf({ id: label, name: record['command'], params: record['params'] }).map(
          (name) => `${label}: ${record['command']} ${name}`,
        )
      : [];
  return [...own, ...planActionNames(record['actions'], label, depth + 1), ...planActionNames(record['step'], label, depth + 1)];
}

/** Names held by the plan actions of `steps` (a `build_project` step, e.g. one `squash_steps` wrote). */
export function planNameHolders(steps: readonly FeatureStep[]): string[] {
  return steps.flatMap((step) => (step.name === 'build_project' ? planActionNames(step.params, `${step.id} (build_project)`) : []));
}

/** Steps of `steps` that are suppressed (a replay skips them, so their picks cannot be attributed) and hold a face name. */
export const suppressedNameHolders = (steps: readonly FeatureStep[]): string[] =>
  steps.filter((step) => step.suppressed === true).flatMap((step) => faceNamesOf(step).map((name) => `${step.id} (${step.name}): ${name}`));

/** `recipe <name>, <step id> (<command>): <name>` for every recipe step that holds a face name (a plan action included): a recipe's entity ids are its own, so they cannot be attributed to a sweep. */
export function recipeNameHolders(recipes: CadDocument['recipes']): string[] {
  return Object.entries(recipes).flatMap(([key, recipe]) => [
    ...recipe.steps.flatMap((step) => faceNamesOf(step).map((name) => `recipe ${key}, ${step.id} (${step.name}): ${name}`)),
    ...planNameHolders(recipe.steps).map((line) => `recipe ${key}, ${line}`),
  ]);
}
