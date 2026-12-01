/** The To Do List aggregation (TR-S3P-10): every provider's findings, filtered, in the deterministic order state, severity, code, first object id. */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import { todoProviders } from '../todoProviders';
import { TODO_SEVERITIES, TODO_STATES, type TodoRow, type TodoState } from './types';

export interface TodoFilter {
  readonly disciplines?: readonly string[] | undefined;
  readonly states?: readonly TodoState[] | undefined;
}

const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

export function compareRows(a: TodoRow, b: TodoRow): number {
  return (
    TODO_STATES.indexOf(a.state) - TODO_STATES.indexOf(b.state) ||
    TODO_SEVERITIES.indexOf(a.severity) - TODO_SEVERITIES.indexOf(b.severity) ||
    compare(a.code, b.code) ||
    compare(a.objectIds[0] ?? '', b.objectIds[0] ?? '') ||
    compare(a.provider, b.provider) ||
    compare(a.message, b.message)
  );
}

function rowsOf(doc: CadDocument, ctx: ExecutionContext | undefined, filter: TodoFilter): TodoRow[] {
  const rows: TodoRow[] = [];
  for (const provider of todoProviders()) {
    if (filter.disciplines !== undefined && !filter.disciplines.includes(provider.discipline)) continue;
    let found: ReturnType<typeof provider.collect>;
    try {
      found = provider.collect(doc, ctx);
    } catch (error) {
      found = [
        {
          code: 'TODO_PROVIDER_FAILED',
          severity: 'warning',
          state: 'error',
          objectIds: [],
          message: `${provider.name} threw: ${error instanceof Error ? error.message : String(error)}`,
        },
      ];
    }
    for (const finding of found) rows.push({ ...finding, provider: provider.name, discipline: provider.discipline });
  }
  return rows.filter((row) => filter.states === undefined || filter.states.includes(row.state)).sort(compareRows);
}

const tally = (values: readonly string[]): Record<string, number> => {
  const counts: Record<string, number> = {};
  for (const value of values) counts[value] = (Object.hasOwn(counts, value) ? (counts[value] as number) : 0) + 1;
  return counts;
};

export function todoList(
  doc: CadDocument,
  ctx: ExecutionContext | undefined,
  filter: TodoFilter,
): { rows: TodoRow[]; counts: Record<'byProvider' | 'byState' | 'bySeverity' | 'byCode' | 'byDiscipline', Record<string, number>> } {
  const rows = rowsOf(doc, ctx, filter);
  return {
    rows,
    counts: {
      byProvider: tally(rows.map((row) => row.provider)),
      byDiscipline: tally(rows.map((row) => row.discipline)),
      byState: tally(rows.map((row) => row.state)),
      bySeverity: tally(rows.map((row) => row.severity)),
      byCode: tally(rows.map((row) => row.code)),
    },
  };
}
