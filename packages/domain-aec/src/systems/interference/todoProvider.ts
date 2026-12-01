/**
 * To Do List provider of the interference records (FR-S3P-27 / FR-SVC-24): every record that is still found (`new` / `kept`) and not accepted
 * (`action` ≠ `none`) is a finding `ICK_SEVERE` / `ICK_CLEARANCE` / `ICK_OPTIONAL` on its object pair; resolved and accepted records are not.
 */

import type { TodoProvider } from '../coordination/todoProviders';
import type { ProviderFinding } from '../coordination/todo/types';
import type { InterferenceSeverity } from './model';
import { getInterference } from './store';

const CODE: Readonly<Record<InterferenceSeverity, string>> = { severe: 'ICK_SEVERE', clearance: 'ICK_CLEARANCE', optional: 'ICK_OPTIONAL' };

export const interferenceTodoProvider: TodoProvider = {
  name: 'run_interference_check',
  discipline: 'interference',
  collect(doc) {
    if (doc.systems?.interference === undefined) return [];
    const findings: ProviderFinding[] = [];
    for (const record of Object.values(getInterference(doc).records)) {
      if (record.state === 'resolved' || record.action === 'none') continue;
      findings.push({
        code: CODE[record.severity],
        severity: record.severity === 'optional' ? 'warning' : 'error',
        state: record.severity === 'optional' ? 'warning' : 'error',
        objectIds: record.pair,
        message: `${record.severity} interference ${record.pair[0]} / ${record.pair[1]} (${record.aspects[0]} / ${record.aspects[1]}), action ${record.action}`,
        fixCommand: 'set_interference_status',
      });
    }
    return findings;
  },
};
