/**
 * Bundled limits of the checks (TR-ELC-09: limits are data with their source and grade, never literals in a check). Copied from
 * docs/systems/02-electrical/validation/data/rulesets/{fill_rules,pulling,separation}.json; a test asserts they equal those files.
 */

export interface RuleValue<T> {
  readonly value: T;
  readonly source: string;
  readonly grade: string;
}

export const FILL_RULES = {
  nec_conduit_one_conductor: { value: 0.53, source: 'ELC-S07 (NEC Ch.9 Table 1)', grade: 'A' },
  nec_conduit_two_conductors: { value: 0.31, source: 'ELC-S07', grade: 'A' },
  nec_conduit_over_two: { value: 0.4, source: 'ELC-S07', grade: 'A' },
} as const satisfies Record<string, RuleValue<number>>;

export const PULLING_RULES = {
  nec_conduit_bends_deg: { value: 360, source: 'ELC-S15 (NEC 344.26 / 358.26)', grade: 'A' },
} as const satisfies Record<string, RuleValue<number>>;

/** Rule id of the default segregation matrix (separation.json `default_matrix`): only equal classes share a tray, conduit or barrier partition. */
export const SEPARATION_DEFAULT_MATRIX = {
  id: 'default_matrix',
  source: 'design default (SYS1 SYS-4), project override',
  grade: 'target',
} as const;

/** Whether a containment of class `lane` accepts a cable of class `cable` (default matrix: equal classes only). */
export const acceptsClass = (lane: string, cable: string): boolean => lane === cable;

/** NEC Ch.9 Table 1 conduit fill limit for `count` conductors, with the rule id it came from. */
export function conduitFillLimit(count: number): {
  readonly limit: number;
  readonly ruleId: string;
  readonly source: string;
  readonly grade: string;
} {
  const [ruleId, rule] =
    count <= 1
      ? (['nec_conduit_one_conductor', FILL_RULES.nec_conduit_one_conductor] as const)
      : count === 2
        ? (['nec_conduit_two_conductors', FILL_RULES.nec_conduit_two_conductors] as const)
        : (['nec_conduit_over_two', FILL_RULES.nec_conduit_over_two] as const);
  return { limit: rule.value, ruleId, source: rule.source, grade: rule.grade };
}
