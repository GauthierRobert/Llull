/**
 * The export gate (plant 11 S3D, TECHNICAL_SPEC §5.2): error findings block an export unless `force` with a non-empty `forceReason`; L0 / L4
 * self-check errors (unforceable rules) block even a forced export (`S3D_SELFCHECK_FAILED`, nothing returned).
 */

import type { S3dFinding } from './types';

export interface ForcedRule {
  readonly ruleId: string;
  readonly count: number;
}

export type GateOutcome =
  | { readonly ok: true; readonly forced: boolean; readonly forcedRules: readonly ForcedRule[] }
  | {
      readonly ok: false;
      readonly code: 'S3D_EXPORT_BLOCKED' | 'S3D_FORCE_REASON_MISSING' | 'S3D_SELFCHECK_FAILED';
      readonly message: string;
      readonly ruleIds: readonly string[];
      readonly findings: readonly S3dFinding[];
    };

const errorsOf = (findings: readonly S3dFinding[]): S3dFinding[] => findings.filter((finding) => finding.severity === 'error');

const ruleIdsOf = (findings: readonly S3dFinding[]): string[] => [...new Set(findings.map((finding) => finding.ruleId))].sort();

/** Gate on the pre-write findings (L0–L3 of the routes being exported). */
export function exportGate(findings: readonly S3dFinding[], force: boolean | undefined, forceReason: string | undefined): GateOutcome {
  const errors = errorsOf(findings);
  const unforceable = errors.filter((finding) => finding.unforceable);
  if (unforceable.length > 0)
    return {
      ok: false,
      code: 'S3D_SELFCHECK_FAILED',
      message: `${unforceable.length} unforceable error(s): ${ruleIdsOf(unforceable).join(', ')}`,
      ruleIds: ruleIdsOf(unforceable),
      findings: unforceable,
    };
  if (force === true && (forceReason === undefined || forceReason.trim() === ''))
    return { ok: false, code: 'S3D_FORCE_REASON_MISSING', message: 'force needs a non-empty forceReason', ruleIds: [], findings: [] };
  if (errors.length > 0 && force !== true)
    return {
      ok: false,
      code: 'S3D_EXPORT_BLOCKED',
      message: `${errors.length} error finding(s): ${ruleIdsOf(errors).join(', ')}`,
      ruleIds: ruleIdsOf(errors),
      findings: errors,
    };
  const forcedRules = ruleIdsOf(errors).map((ruleId) => ({ ruleId, count: errors.filter((finding) => finding.ruleId === ruleId).length }));
  return { ok: true, forced: errors.length > 0, forcedRules };
}

/** Post-write: L0 / L4 errors on the written text are never forceable. Null when the files passed. */
export function selfCheckGate(findings: readonly S3dFinding[]): Extract<GateOutcome, { ok: false }> | null {
  const failed = errorsOf(findings).filter((finding) => finding.layer === 'L0' || finding.layer === 'L4');
  return failed.length === 0
    ? null
    : {
        ok: false,
        code: 'S3D_SELFCHECK_FAILED',
        message: `the written file(s) failed the self-check: ${ruleIdsOf(failed).join(', ')} (writer bug; nothing was written)`,
        ruleIds: ruleIdsOf(failed),
        findings: failed,
      };
}
