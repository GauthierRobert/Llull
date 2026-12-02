/** To Do List provider of the work-package partition (FR-S3P-42): the report findings, active only when the document has work packages. */

import type { TodoProvider } from '../coordination/todoProviders';
import type { ProviderFinding } from '../coordination/todo/types';
import { getConstruction } from './model';
import { workPackageReport, type ReportFinding } from './report';

const STATE: Readonly<Record<ReportFinding['code'], ProviderFinding['state']>> = {
  CWP_UNASSIGNED: 'warning',
  CWP_DOUBLE_ASSIGNED: 'warning',
  CWP_MEMBER_MISSING: 'inconsistent',
  CWP_QUANTITY_STALE: 'out_of_date',
};

const FIX: Readonly<Record<ReportFinding['code'], string>> = {
  CWP_UNASSIGNED: 'assign_work_package',
  CWP_DOUBLE_ASSIGNED: 'assign_work_package',
  CWP_MEMBER_MISSING: 'assign_work_package',
  CWP_QUANTITY_STALE: 'check_piping',
};

export const constructionTodoProvider: TodoProvider = {
  name: 'work_package_report',
  discipline: 'construction',
  collect: (doc) =>
    getConstruction(doc).order.length === 0
      ? []
      : workPackageReport(doc).findings.map((finding) => ({
          code: finding.code,
          severity: 'warning' as const,
          state: STATE[finding.code],
          objectIds: [...finding.packageIds, ...finding.objectIds],
          message: finding.message,
          fixCommand: FIX[finding.code],
        })),
};
