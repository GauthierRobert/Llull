/** Wraps a registered `check_*` command as a To Do provider: runs it through the registry and normalises its issue / finding list. */

import type { CadDocument } from '@core/model/types';
import type { ExecutionContext } from '@core/commands/types';
import { execute, getCommand } from '@core/commands/registry';
import { isRecord } from '@lib/isRecord';
import type { TodoProvider } from '../todoProviders';
import type { ProviderFinding, TodoSeverity, TodoState } from './types';

const OUT_OF_DATE = /STALE|OUT_OF_DATE|BROKEN|STRETCH_FAILED/;
const INCONSISTENT = /MISMATCH|ORPHAN|UNRESOLVED|DANGLING|DUPLICATE|NOT_IN_PID|NOT_IN_3D|UNMATCHED|DISCONNECTED/;
const COMMAND_NAME = /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g;

export function severityOf(raw: unknown): TodoSeverity {
  if (raw === 'error' || raw === 'fail') return 'error';
  return raw === 'warning' || raw === 'warn' ? 'warning' : 'info';
}

/** State of a finding: out of date and inconsistent codes by name, else error for an error severity, else warning. */
export function stateOf(code: string, severity: TodoSeverity): TodoState {
  if (OUT_OF_DATE.test(code)) return 'out_of_date';
  if (INCONSISTENT.test(code)) return 'inconsistent';
  return severity === 'error' ? 'error' : 'warning';
}

/** The first registered command a remediation text names (`assign_plant_object` in "Classify the element with assign_plant_object."). */
export function fixCommandOf(remediation: unknown): string | undefined {
  if (typeof remediation !== 'string') return undefined;
  return remediation.match(COMMAND_NAME)?.find((name) => getCommand(name) !== undefined);
}

const strings = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export function normaliseFinding(item: unknown): ProviderFinding | null {
  if (!isRecord(item) || typeof item['code'] !== 'string') return null;
  const severity = severityOf(item['severity']);
  const fix = fixCommandOf(item['remediation']);
  return {
    code: item['code'],
    severity,
    state: stateOf(item['code'], severity),
    objectIds: strings(item['ids']),
    message: typeof item['message'] === 'string' ? item['message'] : item['code'],
    ...(fix === undefined ? {} : { fixCommand: fix }),
  };
}

export interface CheckWrap {
  readonly name: string;
  readonly discipline: string;
  readonly command: string;
  readonly params: Readonly<Record<string, unknown>>;
  /** Key of the list in `data` that holds the findings. */
  readonly key: 'issues' | 'findings' | 'items';
  /** The check only means something when this holds (a P&ID exists to compare with, access elements exist). */
  readonly when?: (doc: CadDocument) => boolean;
}

export function wrapCheck(wrap: CheckWrap): TodoProvider {
  return {
    name: wrap.name,
    discipline: wrap.discipline,
    collect: (doc: CadDocument, ctx: ExecutionContext | undefined): readonly ProviderFinding[] => {
      if (wrap.when !== undefined && !wrap.when(doc)) return [];
      const result = execute(doc, wrap.command, wrap.params, ctx);
      if (result.rejected === true)
        return [
          {
            code: 'TODO_CHECK_FAILED',
            severity: 'warning',
            state: 'error',
            objectIds: [],
            message: `${wrap.command} did not run: ${result.summary}`,
          },
        ];
      const list = isRecord(result.data) ? result.data[wrap.key] : undefined;
      return Array.isArray(list) ? list.flatMap((item) => normaliseFinding(item) ?? []) : [];
    },
  };
}
