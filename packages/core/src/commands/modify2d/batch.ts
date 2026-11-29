import type { CadDocument } from '../../model/types';
import type { CommandResult } from '../types';
import { z } from '../schema';
import { noop } from '../noop';

/** Outcome of one target of a multi-pick call, as reported in `data.results`. */
interface TargetOutcome {
  readonly id: string;
  readonly applied: boolean;
  readonly summary: string;
}

/** `params.id` (single pick) and `params.ids` (multi-pick) as one ordered, de-duplicated target list. */
export function pickTargets(id: string | undefined, ids: ReadonlyArray<string> | undefined): string[] {
  return [...new Set([...(id === undefined ? [] : [id]), ...(ids ?? [])])];
}

/** Param shape shared by the multi-pick modify commands. */
export const targetParams = (verb: string): { id: z.ZodOptional<z.ZodString>; ids: z.ZodOptional<z.ZodArray<z.ZodString>> } => ({
  id: z.string().optional().describe(`Id of the entity to ${verb}. Give id, ids or both (the targets are merged, duplicates dropped).`),
  ids: z
    .array(z.string())
    .max(500)
    .optional()
    .describe(
      `Ids of several entities to ${verb} in one call (multi-pick, up to 500). Applied in order in one feature step; ` +
        'a target that is refused is skipped and named in the summary and data.results, the others still apply.',
    ),
});

/**
 * Apply `applyOne` to every target in order, each on the document the previous one produced.
 * @invariant one target -> that target's own result (summary unchanged) plus `data.results`; several -> partial success with a precise summary
 * @failure no target / every target refused -> unchanged document, affected:[], summary naming each refusal
 */
export function applyToTargets(
  doc: CadDocument,
  command: string,
  targets: ReadonlyArray<string>,
  applyOne: (current: CadDocument, id: string, index: number) => CommandResult,
): CommandResult {
  if (targets.length === 0) return noop(doc, `${command}: give id or ids — no target entity.`);
  let current = doc;
  const affected: string[] = [];
  const results: TargetOutcome[] = [];
  for (const [index, id] of targets.entries()) {
    const one = applyOne(current, id, index);
    const applied = one.affected.length > 0;
    if (applied) {
      current = one.document;
      for (const touched of one.affected) affected.push(touched);
    }
    results.push({ id, applied, summary: one.summary });
  }
  const done = results.filter((r) => r.applied).length;
  const data = { results, applied: done, refused: results.length - done };
  if (targets.length === 1) return { document: current, summary: results[0]?.summary ?? '', affected, data };
  if (done === 0) {
    const reasons = results.map((r) => `${r.id}: ${r.summary}`).join(' | ');
    return { document: doc, summary: `${command}: all ${results.length} targets refused; no-op. ${reasons}`, affected: [], data };
  }
  const refusals = results.filter((r) => !r.applied).map((r) => `${r.id}: ${r.summary}`);
  const tail = refusals.length === 0 ? '' : ` Refused ${refusals.length}: ${refusals.join(' | ')}`;
  const applied = results.filter((r) => r.applied).map((r) => r.summary);
  return {
    document: current,
    summary: `${command}: applied ${done} of ${results.length} targets. ${applied.join(' ')}${tail}`,
    affected,
    data,
  };
}
