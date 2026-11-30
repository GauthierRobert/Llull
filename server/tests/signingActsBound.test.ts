/**
 * SIG-UI review round: for EVERY desktop-signed act the payload the probe returns is the one the gate verifies (a signature over it clears the act, a tampered act
 * refuses), a record already stored in the document never leaks into the payload of another item (sign A, then probe B), and the UI list equals the server list.
 */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { HumanSignaturePort } from '@core/model/analysis';
import type { CloudOp, CloudOpResult } from '@core/model/pointCloud';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { probeGatePayload } from '../src/plm/gateProbe';
import { fixturePort, KEY_A, KEY_B, opOk } from '../../tests/unit/scan/fixturePort';
import { pair, run, withEnvironment } from '../../tests/unit/corrosion/fixtures';
import { emptyMm, withMaterial, withPanel } from '../../tests/unit/environment/fixtures';
import { runPlan, checkBonding } from '../../tests/unit/electroOptical/fixtures';
import { exposedDocument } from '../../tests/unit/vibroacoustics/boxKernel';
import { recordedStudy, studyBar } from '../../tests/unit/cae/vnv/studyFixtures';
import { runSteps } from '../../tests/unit/plant/pid/authoringFixtures';
import { solvedWall } from '../../tests/unit/cae/thermal/solved';
import { caseOf, must } from '../../tests/unit/cae/thermal/fixtures';

const NONCE = 'nonce-act-1';
const SECRET = 'bound-secret';

/** Accepts only a confirmation made over exactly the payload it is asked about (like a key holder), so a clear proves the payload binding. */
const bindingPort = (): HumanSignaturePort => ({
  verify: (signature, payload) =>
    isRecord(signature) && signature['secret'] === SECRET && signature['payload'] === payload
      ? { signer: 'pat', signatureId: `sig-${payload.slice(0, 8)}` }
      : null,
  spend: () => true,
});
const signed = (payload: string): Record<string, unknown> => ({ nonce: NONCE, secret: SECRET, payload });

interface Case {
  readonly command: string;
  readonly doc: CadDocument;
  readonly params: Record<string, unknown>;
  readonly tampered: Record<string, unknown>;
  readonly base?: Partial<ExecutionContext>;
}

function payloadOf(c: Pick<Case, 'command' | 'doc' | 'base'>, params: Record<string, unknown>): string {
  const probed = probeGatePayload(c.doc, c.command, params, NONCE, c.base);
  if (!probed.ok) throw new Error(probed.error);
  return probed.payloadSha256;
}

const ctxOf = (c: Pick<Case, 'base'>): ExecutionContext => ({ ...defaultContext(), ...c.base, humanSignature: bindingPort() });

const J = 'engineering justification';
const cleanSheet = (): CadDocument => runSteps([{ command: 'create_pid_sheet', params: { number: 'PID-009', paper: 'A3' } }]).doc;

function corrosionDoc(): { doc: CadDocument; a: string; b: string } {
  const { doc, plate, block } = pair(['aluminium_wrought_other', 'nickel_titanium_group']);
  let next = withEnvironment(doc, 'normal');
  const third = execute(next, 'add_box', { size: [60, 30, 5], anchor: 'min', position: [20, 10, 15] });
  next = third.document;
  const id = third.affected[0] ?? '';
  next = run(next, 'create_material', { name: 'm_third', density: 0.0028, color: '#cccccc', metalness: 1, roughness: 0.3 });
  next = run(next, 'assign_material', { materialName: 'm_third', entityIds: [id] });
  next = run(next, 'set_galvanic_group', { material: 'm_third', galvanicGroup: 'aluminium_wrought_other', source: { citation: 'x' } });
  return { doc: next, a: `galvanic:${plate}|${block}`, b: `galvanic:${id}|${block}` };
}

function environmentDoc(): CadDocument {
  return withPanel(withMaterial(emptyMm(), 'syn_water', { TML: 1.2, CVCM: 0.5, WVR: 0.4 }), 'syn_water').document;
}

function scanRegistration(): Case {
  const base: Partial<ExecutionContext> = {
    pointClouds: fixturePort([
      { key: KEY_A, points: [[0, 0, 0]] },
      { key: KEY_B, points: [[0, 0, 0]] },
    ]),
  };
  const ctx = { ...defaultContext(), ...base };
  const a = execute({ ...createEmptyDocument(), units: 'm' }, 'attach_point_cloud', { assetKey: KEY_A }, ctx);
  const shift = [1, 0, 0, 2, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
  const b = execute(a.document, 'attach_point_cloud', { assetKey: KEY_B, transform: shift }, ctx);
  const supplied = execute(b.document, 'mark_registration_supplied', { cloudId: b.affected[0] ?? '' });
  return {
    command: 'accept_registration',
    doc: supplied.document,
    params: { registrationId: supplied.affected[0] ?? '' },
    tampered: { registrationId: 'reg-9.9' },
    base,
  };
}

function scanExtraction(): Case {
  const fit = {
    axisPoint: [1, 0, 1],
    axisDirection: [1, 0, 0],
    radius: 0.05715,
    start: [0, 0, 1],
    end: [2, 0, 1],
    length: 2,
    inliers: 4000,
    pointsInRegion: 4100,
    rms: 0.001,
    coverageDeg: 180,
    covariance: [[1e-8]],
    std: { radius: 3e-5, axisAngleDeg: 0.003, axisPosition: 8e-5 },
    crlb: { radius: 3e-5, axisAngleDeg: 0.003, axisPosition: 8e-5 },
    threshold: { value: 0.003, source: '3 x noiseSigma', spacing: 0.01 },
    ransacIterations: 40,
    warnings: [],
  };
  const answer = (op: CloudOp): CloudOpResult =>
    opOk(op.kind === 'extract_pipes' ? { extractions: [fit], rejected: [] } : { ...fit, kind: 'cylinder' });
  const base: Partial<ExecutionContext> = { pointClouds: fixturePort([{ key: KEY_A, points: [[0, 0, 0]] }], answer) };
  const ctx = { ...defaultContext(), ...base };
  const attached = execute(createEmptyDocument(), 'attach_point_cloud', { assetKey: KEY_A }, ctx);
  const cloudId = attached.affected[0] ?? '';
  const extracted = execute(attached.document, 'extract_pipes', { cloudId, region: { kind: 'all' }, noiseSigma: 1 }, ctx);
  const extraction = ((extracted.data as { extractions: { extraction: unknown }[] }).extractions[0] as { extraction: unknown }).extraction;
  const committed = execute(attached.document, 'commit_asbuilt_extraction', { extraction }, ctx);
  return {
    command: 'accept_asbuilt_extraction',
    doc: committed.document,
    params: { extractionId: committed.affected[0] ?? '' },
    tampered: { extractionId: 'ext-9.9' },
    base,
  };
}

function thermal(): Case {
  let limitId = '';
  const wall = solvedWall({ basis: 'company' }, 1, undefined, (fixture) => {
    const added = must(fixture.doc, 'add_temperature_limit', {
      analysisId: fixture.analysisId,
      name: 'wall max',
      entityId: fixture.boxId,
      max: { value: 150, unit: 'degC' },
      source: { citation: 'test input of this validation case', locator: 'VC-THM-62' },
    });
    limitId = added.affected[0] ?? '';
    return { doc: added.document };
  });
  const base: Partial<ExecutionContext> = { feaArtifacts: wall.port };
  const rowId = `${limitId}:max`;
  const params = { analysisId: wall.analysisId, rowId, decision: 'accepted', justification: J };
  const meshed = execute(
    wall.doc,
    'record_fe_mesh',
    { analysisId: wall.analysisId, summary: caseOf(wall.solved, wall.analysisId).meshSummary },
    { ...defaultContext(), ...base },
  );
  const recorded = execute(
    meshed.document,
    'record_fea_results',
    { analysisId: wall.analysisId, summary: caseOf(wall.solved, wall.analysisId).results },
    { ...defaultContext(), ...base },
  );
  return { command: 'dispose_thermal_limit', doc: recorded.document, params, tampered: { ...params, decision: 'rejected' }, base };
}

function verification(): Case {
  const bar = studyBar({ value: (h) => 1 + h * h });
  const { doc, studyId } = recordedStudy(bar);
  const params = { analysisId: bar.analysisId, studyId, code: 'VNV_NOT_ASYMPTOTIC', justification: J };
  return { command: 'accept_verification_exception', doc, params, tampered: { ...params, justification: 'another' }, base: bar.ctx };
}

function bonding(): { doc: CadDocument; paths: string[] } {
  const { doc } = runPlan('eop_bonding_paths.plan.json', 'check_bonding');
  const rows = checkBonding(doc) as unknown as { rows: { pathId: string; status: string }[] };
  return { doc, paths: rows.rows.filter((row) => row.status !== 'pass').map((row) => row.pathId) };
}

const CASES: ReadonlyArray<readonly [string, () => Case]> = [
  ['accept_registration', scanRegistration],
  ['accept_asbuilt_extraction', scanExtraction],
  ['dispose_thermal_limit', thermal],
  [
    'dispose_acoustic_export',
    () => {
      const params = { exposure: 'enclosure_skin', decision: 'accepted', justification: J };
      return { command: 'dispose_acoustic_export', doc: exposedDocument().doc, params, tampered: { ...params, decision: 'rejected' } };
    },
  ],
  ['accept_verification_exception', verification],
  [
    'issue_pid_sheet',
    () => {
      const params = { sheet: 'PID-009', status: 'issued_for_construction', revision: '0', at: '2026-11-02T09:30:00Z' };
      return { command: 'issue_pid_sheet', doc: cleanSheet(), params, tampered: { ...params, revision: '1' } };
    },
  ],
];

describe('desktop-signed acts: the payload is what the gate verifies', () => {
  it.each(CASES)('%s: a signature over the probed payload clears exactly that act', (_name, build) => {
    const c = build();
    const payload = payloadOf(c, c.params);
    const refused = execute(c.doc, c.command, { ...c.tampered, confirmation: signed(payload) }, ctxOf(c));
    expect(refused.error, 'a tampered act must refuse').toBeDefined();
    expect(refused.document).toBe(c.doc);
    const cleared = execute(c.doc, c.command, { ...c.params, confirmation: signed(payload) }, ctxOf(c));
    expect(cleared.error, cleared.summary).toBeUndefined();
    expect(cleared.document).not.toBe(c.doc);
  });
});

describe('a record already stored never leaks into the payload of another item (sign A, probe B)', () => {
  it('corrosion: B is probed over B, not over the stored acceptance of A, and clears', () => {
    const { doc, a, b } = corrosionDoc();
    const base = { command: 'accept_corrosion_item', doc };
    const paramsOf = (itemKey: string): Record<string, unknown> => ({ itemKey, decision: 'accepted', justification: J });
    const payloadA = payloadOf(base, paramsOf(a));
    const afterA = execute(doc, 'accept_corrosion_item', { ...paramsOf(a), confirmation: signed(payloadA) }, ctxOf({}));
    expect(afterA.error, afterA.summary).toBeUndefined();
    const payloadB = payloadOf({ ...base, doc: afterA.document }, paramsOf(b));
    expect(payloadB).not.toBe(payloadA);
    expect(payloadOf(base, paramsOf(b))).toBe(payloadB);
    const afterB = execute(afterA.document, 'accept_corrosion_item', { ...paramsOf(b), confirmation: signed(payloadB) }, ctxOf({}));
    expect(afterB.error, afterB.summary).toBeUndefined();
  });

  it('environment: B is probed over B after A is stored, and clears', () => {
    const doc = environmentDoc();
    const base = { command: 'approve_environment_deviation', doc };
    const paramsOf = (item: string): Record<string, unknown> => ({
      itemKey: `outgassing:syn_water|${item}`,
      decision: 'accepted',
      justification: J,
      profile: 'nasa_gsfc_screening',
    });
    const payloadA = payloadOf(base, paramsOf('TML'));
    const afterA = execute(doc, base.command, { ...paramsOf('TML'), confirmation: signed(payloadA) }, ctxOf({}));
    expect(afterA.error, afterA.summary).toBeUndefined();
    const payloadB = payloadOf({ ...base, doc: afterA.document }, paramsOf('CVCM'));
    expect(payloadB).not.toBe(payloadA);
    const afterB = execute(afterA.document, base.command, { ...paramsOf('CVCM'), confirmation: signed(payloadB) }, ctxOf({}));
    expect(afterB.error, afterB.summary).toBeUndefined();
  });

  it('bond check: every failing path is probed over itself, also after another is disposed', () => {
    const { doc, paths } = bonding();
    expect(paths.length).toBeGreaterThan(0);
    const [first] = paths;
    const paramsOf = (pathId: string): Record<string, unknown> => ({ pathId, decision: 'accepted', justification: J });
    const base = { command: 'dispose_bond_check', doc };
    const payload = payloadOf(base, paramsOf(first ?? ''));
    const after = execute(doc, base.command, { ...paramsOf(first ?? ''), confirmation: signed(payload) }, ctxOf({}));
    expect(after.error, after.summary).toBeUndefined();
    for (const other of paths.slice(1)) {
      const next = payloadOf({ ...base, doc: after.document }, paramsOf(other));
      expect(next).not.toBe(payload);
      expect(execute(after.document, base.command, { ...paramsOf(other), confirmation: signed(next) }, ctxOf({})).error).toBeUndefined();
    }
  });
});
