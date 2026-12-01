import { defineCommand, z } from '@core/commands/schema';
import { report } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { todoList as aggregate } from '../todo/aggregate';
import { TODO_STATES } from '../todo/types';
import { todoProviders } from '../todoProviders';

/**
 * @affects none (query: returns the same document; results in `data`)
 * @invariant rows = the findings of every registered provider (no dedupe: a check's finding is one row), ordered by state, severity, code, first object id; counts are over the rows kept by the filters
 * @failure a provider that throws or whose wrapped check is refused -> one TODO_PROVIDER_FAILED / TODO_CHECK_FAILED row (a check that did not run never reads as clean)
 */
export const todoList = defineCommand({
  name: 'todo_list',
  description:
    'Query: the To Do List of the document, one list across the disciplines: every finding of the registered check providers - check_piping issues, check_equipment issues, check_plant_data findings, ' +
    'check_pid and check_pid_3d items (only when the document has a P&ID), check_access findings (only when it has stairs, ladders, railings, slabs, gratings or platforms; both rulesets iso_14122 and osha_1910), ' +
    "the integrity findings (INT_*) and the providers other plugins register - so rows = the sum of those checks' findings. " +
    'Each row { provider, discipline, code, severity error | warning | info, state error | inconsistent | out_of_date | warning, objectIds, message, fixCommand? }; state: out_of_date for stale / broken derived results, ' +
    'inconsistent for records that disagree (mismatch, orphan, unresolved, duplicate, not on the P&ID), error for the other errors, warning for the rest; fixCommand = the command the check names to fix it. ' +
    'Order: state (error, inconsistent, out_of_date, warning), severity, code, first object id. Filters: disciplines (piping, equipment, data, pid, structure, integrity, plus those of other plugins), states. ' +
    'Returns data = { total, rows, counts { byProvider, byDiscipline, byState, bySeverity, byCode }, providers }. Does not modify the document. Next: run the fixCommand of a row, then todo_list again (a fixed finding disappears).',
  annotations: { readOnly: true, idempotent: true },
  params: z.object({
    disciplines: z
      .array(z.string())
      .optional()
      .describe('Keep only the providers of these disciplines (piping, equipment, data, pid, structure, integrity, ...). Omit for all.'),
    states: z
      .array(z.enum(TODO_STATES))
      .optional()
      .describe('Keep only rows in these states (error, inconsistent, out_of_date, warning). Omit for all.'),
    limit: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Return at most this many rows (the first in the order above); total and counts still cover every row kept by the filters.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const { rows, counts } = aggregate(doc, ctx, { disciplines: params.disciplines, states: params.states });
    const shown = params.limit === undefined ? rows : rows.slice(0, params.limit);
    const parts = Object.entries(counts.byState).map(([state, count]) => `${count} ${state}`);
    return report(
      doc,
      `todo_list: ${rows.length} row(s)${parts.length === 0 ? '' : ` (${parts.join(', ')})`} from ${todoProviders().length} provider(s)${shown.length < rows.length ? `; first ${shown.length} returned` : ''}.`,
      { total: rows.length, rows: shown, counts, providers: todoProviders().map((provider) => provider.name) },
    );
  },
});
