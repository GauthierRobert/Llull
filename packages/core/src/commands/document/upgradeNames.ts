/**
 * Name rewriting of `upgrade_document`: the persistent face / edge names stored in feature steps (the params the picking commands record:
 * `edgeNames`, `faceNames`, `faceName`, `side1Name`, `names`, and `name` of a fillet corner / blend joint) renumbered to the joined sweep layout.
 * @invariant only string leaves under those keys that read as a persistent name (no whitespace) are touched; ids, display names and notes never are
 */

import type { CadDocument, FeatureStep, Recipe } from '../../model/types';
import { type FaceMapping, renameFaceNames } from '../../geometry/naming/sweepLayoutNames';
import { appendAll } from '../../lib/appendAll';
import { mapStringLeaves } from '../history/regenerate';

const NAME_KEYS: ReadonlySet<string> = new Set(['edgeNames', 'faceNames', 'faceName', 'side1Name', 'names', 'edgeName']);
const NESTED_NAME_KEY = /(?:corners|joints)\[\d+\]\.name$/;
const NAME_LIKE = /^[^\s]+$/;

const keyOf = (path: string): string => path.slice(path.lastIndexOf('.') + 1).replace(/\[\d+\]/g, '');
const isNamePath = (path: string): boolean => NAME_KEYS.has(keyOf(path)) || NESTED_NAME_KEY.test(path);

export interface RenameReport {
  readonly steps: readonly FeatureStep[];
  /** `<step id> (<command>): <name>` per edge that no longer exists. */
  readonly vanished: readonly string[];
  /** Steps holding a face name while two fitted sweeps number their faces differently. */
  readonly ambiguous: readonly string[];
  /** Number of names rewritten. */
  readonly renamed: number;
}

/** Names of `steps` renumbered by `mapping`; `'ambiguous'` (two sweeps number differently) reports every step that holds a bare face token instead. */
export function renameSteps(steps: readonly FeatureStep[], mapping: FaceMapping | 'ambiguous'): RenameReport {
  const vanished: string[] = [];
  const ambiguous: string[] = [];
  let renamed = 0;
  const rewritten = steps.map((step) => {
    const label = `${step.id} (${step.name})`;
    const params = mapStringLeaves(step.params, (text, path) => {
      if (!isNamePath(path) || !NAME_LIKE.test(text)) return text;
      if (mapping === 'ambiguous') {
        if (/(?<![\w.:-])f\d+(?![\w.-])/.test(text)) ambiguous.push(`${label}: ${text}`);
        return text;
      }
      const result = renameFaceNames(text, mapping);
      for (const seam of result.vanished) vanished.push(`${label}: ${seam} (in ${text})`);
      if (result.text !== text) renamed += 1;
      return result.text;
    });
    return { ...step, params };
  });
  return { steps: rewritten, vanished, ambiguous: [...new Set(ambiguous)], renamed };
}

/** `doc.recipes` with the names of every recipe step renumbered (a recipe re-expands into steps that would otherwise carry the old names). */
export function renameRecipes(
  recipes: CadDocument['recipes'],
  mapping: FaceMapping | 'ambiguous',
): { readonly recipes: CadDocument['recipes']; readonly report: RenameReport } {
  const all: FeatureStep[] = [];
  const out: Record<string, Recipe> = {};
  const vanished: string[] = [];
  const ambiguous: string[] = [];
  let renamed = 0;
  for (const [key, recipe] of Object.entries(recipes)) {
    const report = renameSteps(recipe.steps, mapping);
    out[key] = { ...recipe, steps: [...report.steps] };
    appendAll(all, report.steps);
    appendAll(
      vanished,
      report.vanished.map((line) => `recipe ${key}, ${line}`),
    );
    appendAll(
      ambiguous,
      report.ambiguous.map((line) => `recipe ${key}, ${line}`),
    );
    renamed += report.renamed;
  }
  return { recipes: out, report: { steps: all, vanished, ambiguous, renamed } };
}
