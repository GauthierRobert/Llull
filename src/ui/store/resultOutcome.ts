// How a command result reads to the user: done, refused (nothing changed, the summary says why) or failed (rejected / threw / not
// delivered). Derived from the result itself, never from `changed` alone: a refused query changes nothing either way. Presentation only.

import { getCommand } from '@core/commands/registry';
import { classifyFailure } from '@ui/report/classifyFailure';

export type ResultOutcome = 'ok' | 'refused' | 'failed';

interface ResultFacts {
  readonly summary: string;
  /** The document was replaced. */
  readonly changed: boolean;
  /** `execute` refused the call (`rejected` locally, `isError` from the backend). */
  readonly rejected: boolean;
  /** The result carries a machine-readable `error` (a command's own coded no-op). */
  readonly coded: boolean;
  /** The result carries `data` (what a query answers with). */
  readonly hasData: boolean;
}

export function resultOutcome(name: string, facts: ResultFacts): ResultOutcome {
  if (facts.rejected || classifyFailure(facts.summary) === 'internal') return 'failed';
  if (facts.changed) return 'ok';
  if (facts.coded) return 'refused';
  // a query answers with data; a mutating command that changed nothing refused (its summary says why)
  return getCommand(name)?.annotations?.readOnly === true && facts.hasData ? 'ok' : 'refused';
}
