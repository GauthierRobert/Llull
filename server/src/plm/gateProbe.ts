/**
 * The bytes a human signs for a gated command whose payload only the command itself can compute (it binds a fingerprint / results hash of the finding as it
 * is NOW): the host runs the REAL command on the live document with a recording signature port, so the payload is exactly the one the gate verifies, with no
 * second copy of the payload formulas. The run is thrown away (nothing is committed, nothing is signed, no spend happens); only the payload the gate asked its
 * port to verify comes out. A command that refuses before or after its gate gives its refusal instead, so a signature is never made for an act that would fail.
 */

import { randomBytes } from 'node:crypto';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import { isRecord } from '@lib/isRecord';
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

/** What the probe's run may use: the injected defaults plus the read-only stores a check reads (never export files, viewport capture or any write port). */
function probeContext(recorder: HumanSignaturePort, base: Partial<ExecutionContext>): ExecutionContext {
  const full = serverContext(undefined, recorder);
  return {
    ...defaultContext(),
    ...(full.feaArtifacts !== undefined ? { feaArtifacts: full.feaArtifacts } : {}),
    ...(full.objects !== undefined ? { objects: full.objects } : {}),
    ...(full.pointClouds !== undefined ? { pointClouds: full.pointClouds } : {}),
    ...(full.hostVersion !== undefined ? { hostVersion: full.hostVersion } : {}),
    ...base,
    humanSignature: recorder,
  };
}

/**
 * The payload `command` verifies for `params` (without confirmation) and a signer-chosen `nonce` on `doc`.
 * @invariant only a verify call whose signature is the probe's OWN confirmation (it carries a random per-probe marker) is recorded: the re-verification of acceptances already stored in
 *   the document (corrosion / environment checks re-verify them first) never counts, so the payload is that of the act asked for, never of an old record; exactly one distinct payload is required
 * `base` replaces ports of the context (the route never passes it; tests give an in-memory FE artifact store).
 * @failure not a PROBED_ACTS command, a refusal of the command, no or several distinct payloads -> { ok: false, error }
 */
export function probeGatePayload(
  doc: CadDocument,
  command: string,
  params: Readonly<Record<string, unknown>>,
  nonce: string,
  base: Partial<ExecutionContext> = {},
): ProbedPayload {
  if (!PROBED_ACTS.has(command)) return { ok: false, error: `${command} is not a human act the desktop signs.` };
  const marker = randomBytes(16).toString('hex');
  const asked = new Set<string>();
  const recorder: HumanSignaturePort = {
    verify: (signature, payloadSha256) => {
      if (isRecord(signature) && signature['probe'] === marker) {
        asked.add(payloadSha256);
        return { signer: 'probe', signatureId: 'probe' };
      }
      return null;
    },
    spend: () => true,
  };
  const result = execute(doc, command, { ...params, confirmation: { nonce, probe: marker } }, probeContext(recorder, base));
  if (result.error !== undefined) return { ok: false, error: result.summary };
  const [only] = [...asked];
  if (asked.size !== 1 || only === undefined)
    return { ok: false, error: `${command}: ${result.summary} (${asked.size === 0 ? 'nothing to sign' : 'ambiguous payload'})` };
  return { ok: true, payloadSha256: only };
}
