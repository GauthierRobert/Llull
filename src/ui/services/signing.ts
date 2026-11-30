// Client of the local signing endpoints (server `/signing/*`, 09 PLM): the key store and the Ed25519 keys live on this machine, not in the renderer.

import { SERVER_BASE, serverAuthHeaders } from '@ui/serverConfig';
import { isRecord } from '@lib/isRecord';
import { errorMessage } from '@lib/errorMessage';

export interface SigningKey {
  readonly keyId: string;
  readonly userId: string;
  readonly name: string;
  readonly revokedAt?: string;
  /** Whether the desktop app trusted this key (only a trusted key's signature counts). */
  readonly trusted?: boolean;
}

/** The registered, not revoked signing keys of this machine; empty when the backend is unreachable. */
export async function fetchSigningKeys(): Promise<SigningKey[]> {
  try {
    const response = await fetch(`${SERVER_BASE}/signing/keys`, { headers: serverAuthHeaders() });
    const body: unknown = response.ok ? await response.json() : null;
    const keys = isRecord(body) && Array.isArray(body['keys']) ? (body['keys'] as SigningKey[]) : [];
    return keys.filter((key) => key.revokedAt === undefined);
  } catch {
    return [];
  }
}

/** A signature (with the `at` the backend stamped into a host-stamped act) or the reason there is none. */
export type SignResult = { readonly signature: unknown; readonly at?: string } | { readonly error: string };

/**
 * A human-gate confirmation: the key signs the UTF-8 hex `payloadSha256` after the user typed the key passphrase.
 * @failure a wrong passphrase or an unreachable backend -> { error }
 */
export function signPayload(keyId: string, passphrase: string, act: string, payloadSha256: string): Promise<SignResult> {
  return postSign({ kind: 'payload', keyId, passphrase, act, payloadSha256 });
}

/**
 * The desktop gates whose payload binds a fingerprint of the finding as it is now (SIG-UI): the backend runs the real command on the live document to get
 * the payload (`/signing/sign` kind act), so the client sends the act's own params and never a hash. Mirrors `PROBED_ACTS` of the server.
 */
export const SERVER_SIGNED_ACTS: ReadonlySet<string> = new Set([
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

/** Signature over the act `command` with exactly `params` (no confirmation): the payload is computed by the backend from the live document. */
export function signAct(
  keyId: string,
  passphrase: string,
  act: { readonly command: string; readonly params: Record<string, unknown> },
  nonce: string,
): Promise<SignResult> {
  return postSign({ kind: 'act', keyId, passphrase, nonce, ...act });
}

/** PMI review signature: the server computes the payload (with a hash of the reviewed items) from the live document. */
export function signPmiReview(
  keyId: string,
  passphrase: string,
  review: { readonly pmiIds: readonly string[]; readonly decision: 'accept' | 'reject'; readonly comment: string },
  nonce: string,
): Promise<SignResult> {
  return postSign({ kind: 'pmi_review', keyId, passphrase, nonce, ...review });
}

async function postSign(request: Record<string, unknown>): Promise<SignResult> {
  try {
    const response = await fetch(`${SERVER_BASE}/signing/sign`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...serverAuthHeaders() },
      body: JSON.stringify(request),
    });
    const body: unknown = await response.json();
    if (response.ok && isRecord(body) && body['signature'] !== undefined)
      return { signature: body['signature'], ...(typeof body['at'] === 'string' ? { at: body['at'] } : {}) };
    return { error: isRecord(body) && typeof body['error'] === 'string' ? body['error'] : `signing failed (HTTP ${response.status})` };
  } catch (error) {
    return { error: `signing backend unreachable: ${errorMessage(error)}` };
  }
}
