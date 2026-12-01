/** Plant 11 S3D: export-control confirmation, plant.scope and the missing checker reach the S3D rules of export_ifc / export_pcf (review round). */

import { describe, expect, it } from 'vitest';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import type { ExecutionContext } from '@core/commands/types';
import type { GeometryKernel } from '@core/geometry/kernel';
import type { HumanSignaturePort } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { installS3dChecker } from '@aec/plant/interop/s3d/view';
import { ALL_S3D_RULES } from '@aec/plant/interop/s3d/rules/catalog';
import { runRules } from '@aec/plant/interop/s3d/rules/engine';
import { apply } from '../../../../helpers/commandAssertions';
import { boxOf, step } from '../../../materials/support';
import { classifiedDocument, referenceDocument } from './ifcProfileFixtures';
import { pcfScene } from './pcfProfileFixtures';

const port: HumanSignaturePort = { verify: () => ({ signer: 'alice', signatureId: 's1' }) };
const ctx: ExecutionContext = { ...defaultContext(), kernel: {} as unknown as GeometryKernel, humanSignature: port };
const SIGNED = { signature: 'x', nonce: 'n1' };

/** `doc` plus a box of an ITAR-marked material. */
const controlled = (doc: CadDocument): CadDocument => {
  const record = { id: 'secret', designation: 'X', specs: [], licence: 'company-proprietary', exportMarking: { regime: 'ITAR' } };
  return boxOf(step(doc, 'define_material_record', record), 'secret').doc;
};

const restoreChecker = (): void => installS3dChecker((view, layers) => runRules(ALL_S3D_RULES, view, { layers }));

describe('export-control confirmation reaches the S3D rules', () => {
  it('export_ifc profile s3d: a confirmed controlled document is written; an unconfirmed one is refused by the gate', () => {
    const doc = controlled(referenceDocument());
    const refused = execute(doc, 'export_ifc', { profile: 's3d' }, ctx);
    expect(refused.error?.code).toBe('MAT_EXPORT_CONTROLLED');
    const result = execute(doc, 'export_ifc', { profile: 's3d', confirmExportControlled: SIGNED }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    const findings = (result.data as { s3d: { findings: { ruleId: string }[] } }).s3d.findings;
    expect(findings.map((finding) => finding.ruleId)).not.toContain('S3D-GEN-09');
  });

  it('export_pcf profile s3d: a confirmed controlled document is written', () => {
    const scene = pcfScene();
    const doc = controlled(scene.doc);
    const params = { lineIds: [scene.line], profile: 's3d' };
    expect(execute(doc, 'export_pcf', params, ctx).error?.code).toBe('MAT_EXPORT_CONTROLLED');
    const result = execute(doc, 'export_pcf', { ...params, confirmExportControlled: SIGNED }, ctx);
    expect(result.rejected, result.summary).toBeUndefined();
    const findings = (result.data as { s3d: { findings: { ruleId: string }[] } }).s3d.findings;
    expect(findings.map((finding) => finding.ruleId)).not.toContain('S3D-GEN-09');
  });
});

describe('export_ifc profile s3d honours plant.scope', () => {
  it('a bad name outside the scope does not block the scoped export', () => {
    const base = classifiedDocument();
    const doc = apply(base, 'add_equipment', { name: 'bad/name', mark: 'X/Y:Z', location: [9000, 9000], size: [1000, 1000, 1000] });
    const whole = execute(doc, 'export_ifc', { profile: 's3d' });
    const scoped = execute(doc, 'export_ifc', { profile: 's3d', plant: { scope: 'U10' } });
    expect(scoped.rejected, scoped.summary).toBeUndefined();
    expect(whole.error?.code).toBe('S3D_EXPORT_BLOCKED');
  });

  it('a forced export reports S3D-GEN-14', () => {
    const doc = apply(classifiedDocument(), 'add_equipment', {
      name: 'n',
      mark: 'X/Y:Z',
      location: [9000, 9000],
      size: [1000, 1000, 1000],
    });
    const blocked = execute(doc, 'export_ifc', { profile: 's3d' });
    expect(blocked.error?.code).toBe('S3D_EXPORT_BLOCKED');
    const forced = execute(doc, 'export_ifc', { profile: 's3d', force: true, forceReason: 'reviewed' });
    const ids = (forced.data as { s3d: { findings: { ruleId: string }[] } }).s3d.findings.map((finding) => finding.ruleId);
    expect(ids).toContain('S3D-GEN-14');
  });
});

describe('the S3D checker is required', () => {
  it('export_ifc and export_pcf refuse with S3D_PARAM_INVALID when no checker is installed', () => {
    installS3dChecker(null);
    try {
      const ifc = execute(referenceDocument(), 'export_ifc', { profile: 's3d' });
      expect(ifc.error?.code).toBe('S3D_PARAM_INVALID');
      expect(ifc.summary).toContain('s3d-interop plugin not installed');
      const scene = pcfScene();
      const pcf = execute(scene.doc, 'export_pcf', { lineIds: [scene.line], profile: 's3d' });
      expect(pcf.error?.code).toBe('S3D_PARAM_INVALID');
      expect(pcf.summary).toContain('s3d-interop plugin not installed');
    } finally {
      restoreChecker();
    }
  });
});

describe('profile s3d exports are pure', () => {
  const frozen = (doc: CadDocument): string => JSON.stringify(doc);
  it('export_ifc: written, forced and refused runs leave the document untouched and return the same object', () => {
    const doc = classifiedDocument();
    const before = frozen(doc);
    const written = execute(doc, 'export_ifc', { profile: 's3d' });
    const refused = execute(doc, 'export_ifc', { profile: 's3d', schema: 'IFC4X3_ADD2' });
    const bad = apply(doc, 'add_equipment', { name: 'n', mark: 'X/Y:Z', location: [9000, 9000], size: [1000, 1000, 1000] });
    const badBefore = frozen(bad);
    const forced = execute(bad, 'export_ifc', { profile: 's3d', force: true, forceReason: 'reviewed' });
    const blocked = execute(bad, 'export_ifc', { profile: 's3d' });
    expect(frozen(doc)).toBe(before);
    expect(written.document).toBe(doc);
    expect(refused.rejected).toBe(true);
    expect(refused.document).toBe(doc);
    expect(frozen(bad)).toBe(badBefore);
    expect(forced.document).toBe(bad);
    expect(blocked.document).toBe(bad);
  });
  it('export_pcf: written, forced and refused runs leave the document untouched and return the same object', () => {
    const scene = pcfScene();
    const before = frozen(scene.doc);
    const params = { lineIds: [scene.line], profile: 's3d' };
    const written = execute(scene.doc, 'export_pcf', params);
    const forced = execute(scene.doc, 'export_pcf', { ...params, force: true, forceReason: 'reviewed' });
    const refused = execute(createEmptyDocument(), 'export_pcf', params);
    expect(frozen(scene.doc)).toBe(before);
    expect(written.document).toBe(scene.doc);
    expect(forced.document).toBe(scene.doc);
    expect(refused.rejected).toBe(true);
  });
});
