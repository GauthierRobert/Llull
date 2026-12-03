/** To Do List provider of the penetration checks (FR-SVC-14): `check_penetrations` findings (unopened crossings, firestop ratings, orphan / stale provisions). */

import type { TodoProvider } from '../coordination/todoProviders';
import { penetrationFindings } from './findings';

export const penetrationsTodoProvider: TodoProvider = {
  name: 'check_penetrations',
  discipline: 'penetrations',
  collect: (doc) =>
    doc.units !== 'mm'
      ? []
      : penetrationFindings(doc).map((finding) => ({
          code: finding.code,
          severity: finding.severity,
          state: finding.severity,
          objectIds: finding.objectIds,
          message: finding.message,
          fixCommand: finding.fixCommand,
        })),
};
