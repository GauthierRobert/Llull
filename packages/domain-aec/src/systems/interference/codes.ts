import { tableRejection } from '@core/commands/noop';

/** Remediation of every interference refusal code. */
const REMEDIATION: Readonly<Record<string, string>> = {
  ICK_REASON_REQUIRED: 'Pass a non-empty `reason` when accepting an interference (action none).',
  ICK_RECORD_UNKNOWN: 'List the records with run_interference_check and pass one of its record ids.',
  ICK_RECORD_RESOLVED: 'A resolved record is history: run_interference_check again; a hit found again becomes a new record.',
  ICK_CLEARANCE_INVALID:
    'Use keys `<classA>/<classB>` (letters only, e.g. equipment/member) and a distance >= 0 in mm (0 removes the rule).',
  ICK_SCOPE_EMPTY: 'Pass object ids of the building or run, or omit `scope` to check everything.',
};

export const refuseInterference = tableRejection(REMEDIATION);
