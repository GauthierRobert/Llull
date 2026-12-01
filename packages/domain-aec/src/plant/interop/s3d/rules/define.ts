/** Rule constructor (plant 11 S3D): fills the fields every rule derives from its grade (TECHNICAL_SPEC §3.3, FR-S3D-25). */

import type { S3dRule } from './types';

export type S3dRuleInit = Omit<S3dRule, 'unforceable' | 'overridable' | 'sources'> & {
  readonly unforceable?: boolean;
  readonly overridable?: boolean;
  readonly sources?: readonly string[];
};

/**
 * A rule with its defaults: `unforceable` false, `sources` none, and `overridable` (the profile may lower the severity) only for a rule backed by
 * grade B / C evidence that is not an unforceable self-check: a closed-form (L) or documented (A) condition is never lowered by configuration.
 */
export const defineRule = (init: S3dRuleInit): S3dRule => {
  const unforceable = init.unforceable ?? false;
  return {
    ...init,
    unforceable,
    sources: init.sources ?? [],
    overridable:
      init.layer !== 'L0' && init.layer !== 'L4' && (init.overridable ?? (!unforceable && (init.grade === 'B' || init.grade === 'C'))),
  };
};
