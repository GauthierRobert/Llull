/** INT_REPLAY_DIFF: the history replayed from scratch must give the content hash the document has (determinism of the recipe, L8). */

import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { CadDocument } from '@core/model/types';
import type { IntegrityFinding } from './findings';

const hashOf = (doc: CadDocument, ctx: ExecutionContext | undefined): string | null =>
  (execute(doc, 'document_content_hash', {}, ctx).data as { sha256?: string } | undefined)?.sha256 ?? null;

/** One INT_REPLAY_DIFF finding when `replay_history` gives another content hash (or is refused), none when equal or when there is no history. */
export function replayFindings(doc: CadDocument, ctx: ExecutionContext | undefined): IntegrityFinding[] {
  if (doc.featureHistory.length === 0) return [];
  const replayed = execute(doc, 'replay_history', {}, ctx);
  if (replayed.rejected === true)
    return [{ code: 'INT_REPLAY_DIFF', objectIds: [], message: `the history cannot be replayed: ${replayed.summary}` }];
  const [before, after] = [hashOf(doc, ctx), hashOf(replayed.document, ctx)];
  if (before !== null && before === after) return [];
  return [
    {
      code: 'INT_REPLAY_DIFF',
      objectIds: replayed.affected.slice(0, 20),
      message: `replaying ${doc.featureHistory.length} step(s) gives content hash ${String(after).slice(0, 12)}, the document has ${String(before).slice(0, 12)}`,
    },
  ];
}
