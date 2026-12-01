import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseInterference } from '../codes';
import { recordLabel } from '../labels';
import { type InterferenceRecord, RECORD_ACTIONS } from '../model';
import { getInterference, withInterference } from '../store';

const NAME = 'set_interference_status';

/**
 * @affects doc.systems.interference.records[recordId] (action, reason)
 * @invariant action none (accepted) needs a non-blank reason; the action and reason survive every later run while the hit is found
 * @failure unknown record -> ICK_RECORD_UNKNOWN; resolved record -> ICK_RECORD_RESOLVED; action none without reason -> ICK_REASON_REQUIRED; document unchanged
 */
export const setInterferenceStatus = defineCommand({
  name: NAME,
  description:
    'Decide an interference record by its required action: undefined (not looked at yet), edit (the model must be changed) or none (accepted as designed; a non-blank reason is REQUIRED). ' +
    'The decision persists across run_interference_check while the same hit is found; when the hit disappears the record is resolved. ' +
    'Refusals (document unchanged): ICK_REASON_REQUIRED (action none without reason), ICK_RECORD_UNKNOWN (no such record id: take it from run_interference_check data.records[].id or affected), ' +
    'ICK_RECORD_RESOLVED (the interference is gone). Returns data = { record }.',
  params: z.object({
    recordId: z.string().describe('Record id "<lowId>|<highId>|<aspectA>/<aspectB>" from run_interference_check.'),
    action: z.enum(RECORD_ACTIONS).describe('undefined | edit | none (none = accepted; needs `reason`).'),
    reason: z.string().optional().describe('Why the interference is acceptable or what must change; required (non-blank) for action none.'),
  }),
  run: (doc, { recordId, action, reason }): CommandResult => {
    const slice = getInterference(doc);
    const record = slice.records[recordId];
    if (record === undefined)
      return refuseInterference(doc, NAME, 'ICK_RECORD_UNKNOWN', `no interference record "${recordId}"`, [], ['recordId']);
    if (record.state === 'resolved')
      return refuseInterference(doc, NAME, 'ICK_RECORD_RESOLVED', `record "${recordId}" is resolved`, [recordId], ['recordId']);
    const text = reason?.trim() ?? '';
    if (action === 'none' && text === '')
      return refuseInterference(
        doc,
        NAME,
        'ICK_REASON_REQUIRED',
        'accepting an interference (action none) needs a reason',
        [recordId],
        ['reason'],
      );
    const { reason: _dropped, ...rest } = record;
    const updated: InterferenceRecord = text === '' ? { ...rest, action } : { ...rest, action, reason: text };
    const next = withInterference(doc, { ...slice, records: { ...slice.records, [recordId]: updated } });
    return {
      document: next,
      summary: `Interference ${recordLabel(next, updated)}: action ${action}${text === '' ? '' : ` (${text})`}.`,
      affected: [recordId],
      data: { record: updated },
    };
  },
});
