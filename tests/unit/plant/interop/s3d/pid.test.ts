/** Plant 11 S3D M1: rules S3D-PID-01..05 over the 04 PID `check_pid_3d` logic (VC-S3D-16; FR-S3D-19). */

import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../../helpers/commandAssertions';
import { ALL_S3D_RULES } from '@aec/plant/interop/s3d/rules/catalog';
import { runRules } from '@aec/plant/interop/s3d/rules/engine';
import { ruleViewOf } from '@aec/plant/interop/s3d/views/objects';
import { addEquipment, profileDocument } from './s3dFixtures';

function pidScene(tag: string, nozzleDn = 100): CadDocument {
  let doc = apply(profileDocument(), 'create_pid_sheet', { number: 'PID-001', title: 'Feed', paper: 'A3', convention: 'ISA-5.1' });
  const sheet = Object.keys(doc.plant?.pid?.sheets ?? {})[0];
  doc = apply(doc, 'add_pid_equipment', {
    sheet,
    class: 'CentrifugalPump',
    tag,
    at: [200, 80],
    nozzles: [{ subTag: 'N2', side: 'left', dn: nozzleDn }],
  });
  return doc;
}

const findings = (doc: CadDocument, ruleId?: string): ReturnType<typeof runRules> =>
  runRules(ALL_S3D_RULES, ruleViewOf(doc, ['pid'])).filter((item) => ruleId === undefined || item.ruleId === ruleId);

describe('S3D PID rules', () => {
  it('VC-S3D-16: P&ID P-102 against 3D P-101 gives 2 x S3D_PID_TAG_MISMATCH warnings with P3D_* source codes', () => {
    const doc = addEquipment(pidScene('P-102'), 'P-101');
    const mismatches = findings(doc, 'S3D-PID-01');
    expect(mismatches.map((item) => item.code)).toEqual(['S3D_PID_TAG_MISMATCH', 'S3D_PID_TAG_MISMATCH']);
    expect(mismatches.map((item) => item.severity)).toEqual(['warning', 'warning']);
    expect(mismatches.map((item) => item.sourceCode).sort()).toEqual(['P3D_NOT_IN_PID', 'P3D_UNPLACED']);
    expect(mismatches.every((item) => item.grade === 'B' && item.layer === 'L2')).toBe(true);
    expect(findings(doc, 'S3D-PID-05')).toEqual([]);
    expect(findings(doc, 'S3D-PID-04')).toHaveLength(1);
  });

  it('matching tags give no PID-01 finding', () => {
    expect(findings(addEquipment(pidScene('P-101'), 'P-101'), 'S3D-PID-01')).toEqual([]);
  });

  it('a P&ID nozzle with no nozzle record on the paired equipment goes to PID-02', () => {
    const doc = addEquipment(pidScene('P-101'), 'P-101');
    const nozzle = findings(doc).filter((item) => item.ruleId === 'S3D-PID-02');
    expect(nozzle.every((item) => item.code === 'S3D_PID_NOZZLE_MISMATCH' && item.sourceCode?.startsWith('P3D_'))).toBe(true);
  });

  it('a line on one side only goes to PID-03', () => {
    const doc = apply(pidScene('P-101'), 'add_pid_line', {
      sheet: Object.keys(pidScene('P-101').plant?.pid?.sheets ?? {})[0],
      lineNumber: '100-P-1001-A1',
      from: { free: [10, 10] },
      to: { free: [90, 10] },
      dn: 100,
    });
    expect(findings(addEquipment(doc, 'P-101'), 'S3D-PID-03').map((item) => item.sourceCode)).toContain('P3D_UNPLACED');
  });

  it('PID-05: a document with no P&ID reports the route as skipped and raises no mismatch', () => {
    const doc = addEquipment(profileDocument(), 'P-101');
    const all = findings(doc);
    expect(all.map((item) => item.ruleId)).toEqual(['S3D-PID-05']);
    expect(all[0]).toMatchObject({ code: 'S3D_PID_ABSENT', severity: 'info', grade: 'L' });
  });

  it('is pure: the document is not modified by the rules', () => {
    const doc = addEquipment(pidScene('P-102'), 'P-101');
    const before = JSON.stringify(doc);
    findings(doc);
    expect(JSON.stringify(doc)).toBe(before);
    expect(findings(createEmptyDocument()).map((item) => item.ruleId)).toEqual(['S3D-GEN-01', 'S3D-PID-05']);
  });
});
