// Plain-words reading of the lifecycle state of an analysis case (describe_analysis `state`), shared by the list and the case header.

import type { StatusTone } from '@ui/panels/PanelParts';

export interface StateInfo {
  readonly label: string;
  readonly tone: StatusTone;
  /** One line saying what the state means; empty when the label says it all. */
  readonly meaning: string;
  /** Warning styling: the numbers of this case cannot be relied on as they are. */
  readonly warning: boolean;
}

const KNOWN: Readonly<Record<string, StateInfo>> = {
  unmeshed: { label: 'not meshed', tone: 'info', meaning: 'No mesh yet: run the study.', warning: false },
  meshed: { label: 'meshed', tone: 'info', meaning: 'Mesh ready: run the study to solve it.', warning: false },
  solved: { label: 'solved', tone: 'ok', meaning: '', warning: false },
  stale: { label: 'stale', tone: 'warn', meaning: 'The set-up changed since the last run: run it again.', warning: true },
  missing: { label: 'missing', tone: 'warn', meaning: 'The result files are not on this machine: run the study again.', warning: true },
  untrusted: {
    label: 'untrusted',
    tone: 'bad',
    meaning: 'The recorded summary does not match its result files: run the study again to trust the numbers.',
    warning: true,
  },
};

export function stateInfo(state: string): StateInfo {
  return KNOWN[state] ?? { label: state, tone: 'info', meaning: '', warning: false };
}

const OUTDATED: ReadonlySet<string> = new Set(['stale', 'unmeshed', 'meshed', 'missing']);

/** Recorded results do not belong to the set-up on screen, or cannot be read here: nothing of them is shown. */
export const resultsOutdated = (state: string): boolean => OUTDATED.has(state);
