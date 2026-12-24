/**
 * SIG-UI: the desktop signs the human gates that bind a fingerprint of the finding (`/signing/sign` kind `act`). The server runs the REAL command with a recording
 * port to get the payload the gate verifies; the signature then clears the command through the real key-store port, and a tampered act does not.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';
import { app } from '../src/index';
import { _resetHistory } from '../src/live/commandBus';
import { _resetLiveDoc, setLiveDoc } from '../src/live/liveDocument';
import { PROBED_ACTS, probeGatePayload } from '../src/plm/gateProbe';
import { GATE_CONTEXT, createSignaturePort } from '../src/plm/signaturePort';
import { createTrustStore } from '../src/plm/trustStore';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { PASSPHRASE, type TestHome, testHome, trustedKey } from './plmTestSupport';
import { pair, withEnvironment } from '../../tests/unit/corrosion/fixtures';
import { emptyMm, withMaterial, withPanel } from '../../tests/unit/environment/fixtures';
import { runPlan } from '../../tests/unit/electroOptical/fixtures';
import { apply } from '../../tests/helpers/commandAssertions';
import { runSteps } from '../../tests/unit/plant/pid/authoringFixtures';

let home: TestHome;
beforeEach(() => {
  home = testHome();
  home.apply();
  _resetLiveDoc();
  _resetHistory();
});
afterEach(() => home.cleanup());

interface Case {
  readonly command: string;
  readonly doc: CadDocument;
  readonly params: Record<string, unknown>;
  /** The same params with one signed field changed. */
  readonly tampered: Record<string, unknown>;
  readonly gateCode: string;
}

function corrosion(): Case {
  const { doc, plate, block } = pair(['aluminium_wrought_other', 'nickel_titanium_group']);
  const params = { itemKey: `galvanic:${plate}|${block}`, decision: 'accepted', justification: 'sealed per drawing note 4' };
  return {
    command: 'accept_corrosion_item',
    doc: withEnvironment(doc, 'normal'),
    params,
    tampered: { ...params, decision: 'rejected' },
    gateCode: 'COR_HUMAN_GATE',
  };
}

function environment(): Case {
  let doc = withMaterial(emptyMm(), 'syn_water', { TML: 1.2, CVCM: 0.02, WVR: 0.4 });
  doc = withPanel(doc, 'syn_water').document;
  const params = {
    itemKey: 'outgassing:syn_water|TML',
    decision: 'accepted',
    justification: 'deviation DEV-17',
    profile: 'nasa_gsfc_screening',
  };
  return {
    command: 'approve_environment_deviation',
    doc,
    params,
    tampered: { ...params, justification: 'another' },
    gateCode: 'ENV_HUMAN_GATE',
  };
}

function bonding(): Case {
  const { doc, aliases } = runPlan('eop_bonding_paths.plan.json', 'check_bonding');
  const params = { pathId: aliases['p2'] ?? '', decision: 'accepted', justification: 'bonded by strap B-4' };
  return { command: 'dispose_bond_check', doc, params, tampered: { ...params, decision: 'rejected' }, gateCode: 'EOP_HUMAN_GATE' };
}

function colour(): Case {
  const piped = apply(createEmptyDocument(), 'add_pipe_run', {
    points: [
      [0, 0, 0],
      [1000, 0, 0],
    ],
    dn: 50,
    service: 'cooling water',
  });
  const scheme = (profileId: string): Record<string, unknown> => ({
    scheme: 'asme_a13_1',
    profileId,
    serviceMap: { 'cooling water': 'water' },
    markerLetters: true,
  });
  const doc = apply(apply(piped, 'apply_service_colour_scheme', scheme('svc')), 'apply_service_colour_scheme', scheme('other'));
  return {
    command: 'approve_colour_profile',
    doc,
    params: { profileId: 'svc' },
    tampered: { profileId: 'other' },
    gateCode: 'VIS_HUMAN_GATE',
  };
}

const CASES: readonly (readonly [string, () => Case])[] = [
  ['accept_corrosion_item', corrosion],
  ['approve_environment_deviation', environment],
  ['dispose_bond_check', bonding],
  ['approve_colour_profile', colour],
];

const sign = (keyId: string, body: Record<string, unknown>): request.Test =>
  request(app)
    .post('/signing/sign')
    .send({ kind: 'act', keyId, passphrase: PASSPHRASE, nonce: 'nonce-act-1', ...body });

describe('/signing/sign kind act', () => {
  it.each(CASES)('%s: the signature clears exactly the act it was made for', async (_name, build) => {
    const key = await trustedKey(home, 'u-1');
    const { command, doc, params, tampered, gateCode } = build();
    setLiveDoc(doc);
    const signed = await sign(key.record.keyId, { command, params });
    expect(signed.status).toBe(200);
    expect(signed.body.signature).toMatchObject({ alg: 'Ed25519', keyId: key.record.keyId, nonce: 'nonce-act-1' });
    const probed = probeGatePayload(doc, command, params, 'nonce-act-1');
    expect(probed).toEqual({ ok: true, payloadSha256: signed.body.payloadSha256 });
    expect(GATE_CONTEXT + signed.body.payloadSha256).toContain('llull-gate-v1:');

    const port = createSignaturePort(createTrustStore(home.trust));
    const ctx = { ...defaultContext(), humanSignature: port };
    // a tampered act is not covered by the signature
    const refused = execute(doc, command, { ...tampered, confirmation: signed.body.signature }, ctx);
    expect(refused.error?.code).toBe(gateCode);
    expect(refused.document).toBe(doc);
    // the exact act clears it, as the signer
    const cleared = execute(doc, command, { ...params, confirmation: signed.body.signature }, ctx);
    expect(cleared.error).toBeUndefined();
    expect(cleared.document).not.toBe(doc);
    expect(cleared.summary).toContain('u-1');
    // a signature is single use
    expect(execute(cleared.document, command, { ...params, confirmation: signed.body.signature }, ctx).document).toBe(cleared.document);
  });

  it('refuses (400, no signature) a command that is not a desktop act, a bad nonce and a subject the command itself refuses', async () => {
    const key = await trustedKey(home, 'u-1');
    const { doc, params, command } = corrosion();
    setLiveDoc(doc);
    for (const body of [
      { command: 'add_box', params: {} },
      { command: 'release_item', params: {} },
      { command, params, nonce: 'short' },
      { command, params: { ...params, itemKey: 'galvanic:nope' } },
      { command, params: { ...params, justification: ' ' } },
    ])
      expect((await sign(key.record.keyId, body)).status).toBe(400);
  });

  it('every act of the list asks for a signature on a real subject only: an empty document gets the command refusal, never a payload', () => {
    expect(PROBED_ACTS.size).toBe(10);
    for (const command of PROBED_ACTS) {
      const probed = probeGatePayload(createEmptyDocument(), command, {}, 'nonce-act-1');
      expect(probed.ok, command).toBe(false);
    }
  });

  it('a host-stamped act (issue_pid_sheet): the backend stamps `at`, the signature clears only that `at`, a client `at` is refused', async () => {
    const key = await trustedKey(home, 'u-1');
    const doc = runSteps([{ command: 'create_pid_sheet', params: { number: 'PID-009', paper: 'A3' } }]).doc;
    setLiveDoc(doc);
    const params = { sheet: 'PID-009', status: 'issued_for_construction', revision: '0' };
    const command = 'issue_pid_sheet';
    expect((await sign(key.record.keyId, { command, params: { ...params, at: '2026-11-02T09:30:00Z' } })).status).toBe(400);
    const signed = await sign(key.record.keyId, { command, params });
    expect(signed.status).toBe(200);
    expect(typeof signed.body.at).toBe('string');
    const ctx = { ...defaultContext(), humanSignature: createSignaturePort(createTrustStore(home.trust)) };
    const other = execute(doc, command, { ...params, at: '2026-11-02T09:30:00Z', confirmation: signed.body.signature }, ctx);
    expect(other.error?.code).toBe('PID_HUMAN_GATE');
    const cleared = execute(doc, command, { ...params, at: signed.body.at, confirmation: signed.body.signature }, ctx);
    expect(cleared.error, cleared.summary).toBeUndefined();
    expect(cleared.document).not.toBe(doc);
  });

  it('a wrong passphrase never signs an act', async () => {
    const key = await trustedKey(home, 'u-1');
    const { doc, params, command } = corrosion();
    setLiveDoc(doc);
    const response = await request(app)
      .post('/signing/sign')
      .send({ kind: 'act', keyId: key.record.keyId, passphrase: 'wrong passphrase!', nonce: 'nonce-act-1', command, params });
    expect(response.status).toBe(403);
  });
});
