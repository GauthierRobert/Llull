/**
 * The bytes a human signs for a gated command whose payload only the command itself can compute (it binds a fingerprint / results hash of the finding as it
 * is NOW): the host runs the REAL command on the live document with a recording signature port, so the payload is exactly the one the gate verifies, with no
 * second copy of the payload formulas. The run is thrown away (nothing is committed, nothing is signed, no spend happens); only the payload the gate asked its
 * port to verify comes out. A command that refuses before or after its gate gives its refusal instead, so a signature is never made for an act that would fail.
 */

import { execute } from '@core/commands/registry';
import type { HumanSignaturePort } from '@core/model/analysis';
import type { CadDocument } from '@core/model/types';
import { serverContext } from '../fea/context';

/** The gated commands the desktop signs through `/signing/sign` kind `act` (SIG-UI): the human gates that have no payload query of their own. */
export const PROBED_ACTS: ReadonlySet<string> = new Set([
  'accept_registration',
  'accept_asbuilt_extraction',
  'dispose_thermal_limit',
  'accept_corrosion_item',
  'dispose_bond_check',
  'approve_environment_deviation',
  'dispose_acoustic_export',
  'accept_verification_exception',
  'approve_colour_profile',
  'issue_pid_sheet',
]);

export type ProbedPayload = { readonly ok: true; readonly payloadSha256: string } | { readonly ok: false; readonly error: string };

/**
 * The payload `command` verifies for `params` (without confirmation) and a signer-chosen `nonce` on `doc`.
 * @failure not a PROBED_ACTS command, a refusal of the command, or a command that never asked for a signature -> { ok: false, error }
 */
export function probeGatePayload(
  doc: CadDocument,
  command: string,
  params: Readonly<Record<string, unknown>>,
  nonce: string,
): ProbedPayload {
  if (!PROBED_ACTS.has(command)) return { ok: false, error: `${command} is not a human act the desktop signs.` };
  const asked: string[] = [];
  const recorder: HumanSignaturePort = {
    verify: (_signature, payloadSha256) => {
      asked.push(payloadSha256);
      return { signer: 'probe', signatureId: 'probe' };
    },
    spend: () => true,
  };
  const result = execute(doc, command, { ...params, confirmation: { nonce } }, serverContext(undefined, recorder));
  const first = asked[0];
  if (result.error !== undefined) return { ok: false, error: result.summary };
  if (first === undefined) return { ok: false, error: `${command}: ${result.summary} (nothing to sign)` };
  return { ok: true, payloadSha256: first };
}
