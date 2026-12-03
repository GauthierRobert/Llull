/** To Do List provider of the trench findings (FR-S3P-49), active only when the document has trenches. */

import type { TodoProvider } from '../../systems/coordination/todoProviders';
import { getCivil } from '../model';
import { trenchFindings } from './trenchFindings';

export const trenchTodoProvider: TodoProvider = {
  name: 'check_trenches',
  discipline: 'civil',
  collect: (doc) =>
    getCivil(doc).order.length === 0
      ? []
      : trenchFindings(doc).map((finding) => ({
          code: finding.code,
          severity: 'warning' as const,
          state: finding.code === 'TRN_CONTAINED_MISSING' ? ('inconsistent' as const) : ('warning' as const),
          objectIds: finding.objectIds,
          message: finding.message,
          fixCommand: 'update_trench',
        })),
};
