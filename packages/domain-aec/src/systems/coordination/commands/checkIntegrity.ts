import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { integrityFindings, type IntegrityFinding } from '../integrity/findings';
import { replayFindings } from '../integrity/replay';

/** The finding as the commands report it. */
export const findingRow = (finding: IntegrityFinding): Record<string, unknown> => ({
  code: finding.code,
  objectIds: finding.objectIds,
  message: finding.message,
  repairable: finding.action !== undefined,
  ...(finding.action === undefined ? {} : { action: finding.action.kind }),
});

export const tallyByCode = (findings: readonly IntegrityFinding[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const finding of findings) counts[finding.code] = (Object.hasOwn(counts, finding.code) ? (counts[finding.code] as number) : 0) + 1;
  return counts;
};

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant reads every cross-reference of doc.plant (run ends, line links, plant objects and their model objects, tags), the hosts of building elements and the statuses; all findings are severity error
 * @invariant replay: true re-runs the history (replay_history on a copy) and compares content hashes; the document itself is never replaced
 */
export const checkIntegrity = defineCommand({
  name: 'check_integrity',
  description:
    'Query: integrity check of the document - dangling references and determinism. Findings (all errors): INT_DANGLING_PORT (a routed run end connected to a nozzle, tie-in, run end or branch that no longer exists), ' +
    'INT_DANGLING_HOST (a run of a missing line, a plant object linked to a missing line object, a hosted building element or pipe support whose host / steel member is gone, a status of a deleted object), ' +
    'INT_ORPHAN_TAG (a plant object whose model object is gone, so its tag stands for nothing), INT_DUPLICATE_TAG (a tag held by several objects of colliding scopes), ' +
    'INT_REPLAY_DIFF (only with replay: true: replaying the history gives another content hash). Reserved tags without a model object are not findings (check_plant_data reports them). ' +
    'Returns data = { total, findings [{ code, objectIds, message, repairable, action? }], counts { byCode }, replayChecked }. Does not modify the document. Next: repair_integrity (dry run by default) removes or re-links what is repairable.',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    replay: z
      .boolean()
      .optional()
      .describe(
        'true: also replay the whole history on a copy and compare content hashes (INT_REPLAY_DIFF). Default false (it re-runs every step).',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const findings = [...integrityFindings(doc), ...(params.replay === true ? replayFindings(doc, ctx) : [])];
    const counts = tallyByCode(findings);
    const parts = Object.entries(counts).map(([code, count]) => `${code} x${count}`);
    return report(
      doc,
      `check_integrity: ${findings.length === 0 ? 'clean' : `${findings.length} finding(s): ${parts.join(', ')}`}${params.replay === true ? '; history replayed' : ''}.`,
      { total: findings.length, findings: findings.map(findingRow), counts: { byCode: counts }, replayChecked: params.replay === true },
    );
  },
});
