/** To Do List findings (FR-S3P-27, TR-S3P-10): the normalised row every provider returns. */

export const TODO_STATES = ['error', 'inconsistent', 'out_of_date', 'warning'] as const;
/** error = a check failed; inconsistent = records disagree; out_of_date = a derived result no longer follows its source; warning = review or data quality. */
export type TodoState = (typeof TODO_STATES)[number];

export const TODO_SEVERITIES = ['error', 'warning', 'info'] as const;
export type TodoSeverity = (typeof TODO_SEVERITIES)[number];

export interface TodoFinding {
  /** Name of the provider that raised it (set by the aggregator when absent). */
  readonly provider: string;
  readonly code: string;
  readonly severity: TodoSeverity;
  readonly state: TodoState;
  /** Ids of the objects the finding is about (may be empty for a document-level finding). */
  readonly objectIds: readonly string[];
  readonly message: string;
  /** Name of the command that fixes it, when one does. */
  readonly fixCommand?: string;
}

/** What a provider returns: the aggregator adds `provider`. */
export type ProviderFinding = Omit<TodoFinding, 'provider'>;

export interface TodoRow extends TodoFinding {
  readonly discipline: string;
}
