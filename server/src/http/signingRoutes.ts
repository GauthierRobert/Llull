/**
 * Local signing endpoints for the desktop app (09 PLM TR-PLM-08): the human types a key passphrase in the app, the backend signs with the key store of
 * this machine and returns the signature; nothing is stored and the passphrase is never logged or returned. Typed requests only, so the server (not the
 * caller) builds the bytes it signs wherever it can:
 *   GET  /signing/keys   enrolled public keys (userId, name, public key, revoked, trusted)
 *   POST /signing/sign   { kind: 'gate', keyId, passphrase, command, params, nonce }   a plm human act: the payload comes from `plm_act_payload` on the live document
 *                        { kind: 'manifest', keyId, passphrase, revision, manifestKind?, meaning? }   the canonical manifest bytes come from `release_manifest`
 *                        { kind: 'pmi_review', keyId, passphrase, pmiIds, decision, comment, nonce }   accept_pmi_review: the payload (with a hash of the
 *                        reviewed items) is computed here from the live document
 *                        { kind: 'payload', keyId, passphrase, act, payloadSha256 }   the dispose_* acts of other gaps, whose payload the client computed from the
 *                        row it shows (the server cannot recompute analysis rows): `act` must be one of DISPOSE_ACTS, and every such signature is written to
 *                        the audit chain; the signed bytes are context-prefixed (`llull-gate-v1:`), so they cannot be replayed as a manifest
 *                        { kind: 'act', keyId, passphrase, command, params, nonce }   the desktop gates whose payload binds a fingerprint of the finding as it is now
 *                        (corrosion / bond / environment / acoustic / thermal / verification-exception / colour profile / P&ID issue / scan acceptance): the payload is the one
 *                        the REAL command asks the signature port to verify on the live document (gateProbe), so it is computed here, never by the client; audited once signed
 *                        (the scan acceptances accept_registration / accept_asbuilt_extraction sign ONLY through this kind: no client-chosen hash)
 * Wrong passphrases are counted per key and persisted (signingLock): after four, each further one doubles the lock (429), surviving restarts.
 */

import { Router, type RequestHandler } from 'express';
import { execute, getCommand } from '@core/commands/registry';
import { pmiReviewPayload } from '@core/commands/pmi/review';
import { isRecord } from '@lib/isRecord';
import { getLiveDoc } from '../live/liveDocument';
import { guardMutation, guardRead } from './security';
import { appendSafely, paramsHash } from '../plm/auditChain';
import { auditLogOf } from '../host/hostRun';
import { createKeyStore } from '../plm/keyStore';
import { clearFailures, lockedForMs, recordFailure } from '../plm/signingLock';
import { probeGatePayload } from '../plm/gateProbe';
import { GATE_CONTEXT } from '../plm/signaturePort';
import { createTrustStore } from '../plm/trustStore';

/** The dispose acts a client-computed payload may be signed for (kind 'payload'). */
const DISPOSE_ACTS: ReadonlySet<string> = new Set([
  'dispose_margin',
  'dispose_thermal_limit',
  'dispose_fit_result',
  'set_review_disposition',
]);

/** Audit-chain entry of a signature request (the payload hash and who asked; the passphrase and the signature never). */
function auditSigning(key: { readonly keyId: string; readonly userId: string }, act: string, payloadSha256: string): void {
  const log = auditLogOf();
  if (log !== null)
    appendSafely(log, {
      ts: new Date().toISOString(),
      source: 'signing',
      command: `sign:${act}`,
      paramsSha256: paramsHash({ keyId: key.keyId, payloadSha256 }),
      summary: `key ${key.keyId} of ${key.userId} asked to sign ${act} payload ${payloadSha256}`,
      changed: false,
      rejected: false,
      affectedCount: 0,
    });
}

interface SigningRequest {
  readonly text: string;
  readonly reply: (signature: string) => unknown;
  /** Written to the audit chain once the key has signed (never for a refused passphrase). */
  readonly audit: () => void;
}

interface SigningKey {
  readonly keyId: string;
  readonly userId: string;
  readonly publicKey: string;
}

/** A desktop act (kind 'act'): the payload is what the real command verifies on the live document (gateProbe); a malformed request or a refusal of the command is an error. */
function actRequest(body: Record<string, unknown>, key: SigningKey): SigningRequest | { readonly error: string } {
  const { command, params, nonce } = body;
  if (typeof command !== 'string' || !isRecord(params) || typeof nonce !== 'string' || nonce.length < 8)
    return { error: 'A signed act needs command, params (an object) and a nonce of at least 8 characters.' };
  // a host-stamped act (issue_pid_sheet) signs its `at`: always stamped HERE (a client-supplied one is refused) and returned, so the dispatched params are the signed ones
  const hostStamped = getCommand(command)?.paramsSchema.properties['at'] !== undefined;
  if (hostStamped && params['at'] !== undefined)
    return { error: `${command}: the time of the act is stamped by the backend; send no \`at\`.` };
  const stamped = hostStamped ? { at: new Date().toISOString() } : {};
  const probed = probeGatePayload(getLiveDoc(), command, { ...params, ...stamped }, nonce);
  if (!probed.ok) return { error: probed.error };
  return {
    audit: () => auditSigning(key, command, probed.payloadSha256),
    text: `${GATE_CONTEXT}${probed.payloadSha256}`,
    reply: (signature) => ({
      signature: { alg: 'Ed25519', keyId: key.keyId, publicKey: key.publicKey, signature, nonce },
      payloadSha256: probed.payloadSha256,
      ...stamped,
    }),
  };
}

/** A client-computed payload (kind 'payload'): only the DISPOSE_ACTS; null = not a valid request. */
function payloadRequest(body: Record<string, unknown>, key: SigningKey): SigningRequest | null {
  const { act, payloadSha256 } = body;
  if (typeof act !== 'string' || !DISPOSE_ACTS.has(act) || typeof payloadSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(payloadSha256))
    return null;
  return {
    audit: () => auditSigning(key, act, payloadSha256),
    text: `${GATE_CONTEXT}${payloadSha256}`,
    reply: (signature) => ({ signature: { alg: 'Ed25519', keyId: key.keyId, publicKey: key.publicKey, signature } }),
  };
}

export function buildSigningRouter(restLimiter: RequestHandler): Router {
  const router = Router();
  router.get('/signing/keys', restLimiter, guardRead(), (_req, res) => {
    const trust = createTrustStore();
    res.status(200).json({
      keys: createKeyStore()
        .list()
        .map((key) => ({ ...key, trusted: trust.find(key.publicKey) !== null })),
    });
  });
  router.post('/signing/sign', restLimiter, guardMutation(), async (req, res) => {
    const body: unknown = req.body;
    if (!isRecord(body) || typeof body['keyId'] !== 'string' || typeof body['passphrase'] !== 'string')
      return void res
        .status(400)
        .json({ error: 'Body needs keyId and passphrase (strings) and a typed request (kind gate | manifest | payload).' });
    const store = createKeyStore();
    const key = store.find(body['keyId']);
    if (key === undefined) return void res.status(400).json({ error: 'Unknown key.' });
    const kind = body['kind'];
    let text: string | null = null;
    let reply: (signature: string) => unknown = () => null;
    let audit: () => void = () => undefined;
    const now = Date.now();
    const locked = lockedForMs(key.keyId, now);
    if (locked > 0)
      return void res.status(429).json({ error: `Too many failed attempts for this key; wait ${Math.ceil(locked / 1000)} s.` });
    if (kind === 'gate' && typeof body['command'] === 'string' && isRecord(body['params']) && typeof body['nonce'] === 'string') {
      const payload = execute(getLiveDoc(), 'plm_act_payload', { command: body['command'], params: body['params'], nonce: body['nonce'] });
      const hash = (payload.data as { payloadSha256?: string } | undefined)?.payloadSha256;
      if (hash === undefined) return void res.status(400).json({ error: payload.summary });
      text = `${GATE_CONTEXT}${hash}`;
      reply = (signature) => ({
        signature: { alg: 'Ed25519', keyId: key.keyId, publicKey: key.publicKey, signature, nonce: body['nonce'] },
        payloadSha256: hash,
      });
    } else if (kind === 'manifest' && typeof body['revision'] === 'string') {
      const manifest = execute(getLiveDoc(), 'release_manifest', {
        revision: body['revision'],
        ...(body['manifestKind'] === 'iteration' ? { kind: 'iteration' } : {}),
        ...(typeof body['meaning'] === 'string' ? { meaning: body['meaning'] } : {}),
      });
      const canonical = (manifest.data as { canonical?: string } | undefined)?.canonical;
      if (canonical === undefined) return void res.status(400).json({ error: manifest.summary });
      text = canonical;
      reply = (signature) => ({ signature, keyId: key.keyId, publicKey: key.publicKey, signer: { userId: key.userId, name: key.name } });
    } else if (
      kind === 'pmi_review' &&
      Array.isArray(body['pmiIds']) &&
      body['pmiIds'].every((id) => typeof id === 'string') &&
      (body['decision'] === 'accept' || body['decision'] === 'reject') &&
      typeof body['comment'] === 'string' &&
      typeof body['nonce'] === 'string'
    ) {
      const doc = getLiveDoc();
      const ids = body['pmiIds'] as string[];
      if (ids.length === 0 || ids.some((id) => doc.pmi?.items[id] === undefined))
        return void res.status(400).json({ error: 'Unknown PMI item.' });
      const hash = pmiReviewPayload(doc, ids, body['decision'], body['comment'], body['nonce']);
      text = `${GATE_CONTEXT}${hash}`;
      reply = (signature) => ({
        signature: { alg: 'Ed25519', keyId: key.keyId, publicKey: key.publicKey, signature, nonce: body['nonce'] },
        payloadSha256: hash,
      });
    } else if (kind === 'act') {
      const act = actRequest(body, key);
      if ('error' in act) return void res.status(400).json({ error: act.error });
      ({ text, reply, audit } = act);
    } else if (kind === 'payload') {
      const payload = payloadRequest(body, key);
      if (payload !== null) ({ text, reply, audit } = payload);
    }
    if (text === null) return void res.status(400).json({ error: 'Unknown or malformed request kind.' });
    const signature = await store.sign(key.keyId, body['passphrase'], text);
    if (signature === null) {
      recordFailure(key.keyId, now);
      return void res.status(403).json({ error: 'The key could not sign: wrong passphrase, or the key is revoked.' });
    }
    clearFailures(key.keyId);
    audit();
    res.status(200).json(reply(signature));
  });
  return router;
}
