/** Plant 11 S3D M1: `check_s3d_export` (VC-S3D-03, 15; FR-S3D-05, 06): status, counts, paging, scope, layers, refusals, purity. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { apply, data, expectRefusal } from '../../../../helpers/commandAssertions';
import { addEquipment as addPlantEquipment, assignPump, libraryDocument } from '../../data/dataFixtures';
import { addEquipment, addMember, profileDocument } from './s3dFixtures';

interface Finding {
  ruleId: string;
  code: string;
  severity: string;
  layer: string;
  grade: string;
  ids: string[];
  paths: string[];
  message: string;
  fixHint: string;
}
interface Answer {
  status: string;
  counts: { error: number; warning: number; info: number };
  byRoute: Record<string, { error: number; warning: number; info: number }>;
  findings: Finding[];
  total: number;
  returned: number;
  profileHash: string;
  tablesHash: string;
  rulesRun: number;
  routes: string[];
}

const check = (doc: ReturnType<typeof profileDocument>, params: Record<string, unknown> = {}): Answer =>
  data<Answer>(doc, 'check_s3d_export', params);

describe('check_s3d_export', () => {
  it('runs on the routes that have objects and fails on an unmapped hierarchy (VC-S3D-15)', () => {
    const doc = addEquipment(profileDocument(), 'P-101');
    const answer = check(doc);
    expect(answer.routes).toEqual(['reference', 'equipment']);
    expect(answer.status).toBe('fail');
    expect(answer.findings.find((finding) => finding.code === 'S3D_DAT_HIERARCHY_UNMAPPED')).toMatchObject({
      ruleId: 'S3D-DAT-01',
      severity: 'error',
      layer: 'L3',
      grade: 'L',
    });
    expect(answer.counts.error).toBe(answer.findings.filter((finding) => finding.severity === 'error').length);
    expect(answer.byRoute['equipment']?.error).toBeGreaterThan(0);
    expect(answer.profileHash).toMatch(/^sha256:/);
    expect(answer.tablesHash).toMatch(/^sha256:/);
    expect(answer.rulesRun).toBeGreaterThan(0);
    const severities = answer.findings.map((finding) => finding.severity);
    expect(severities).toEqual(
      [...severities].sort((a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b)),
    );
  });

  it('VC-S3D-03: the plant offset gives S3D_COORD_LARGE as a warning and no GEN error', () => {
    const doc = addMember(profileDocument({ origin: { offsetM: [512000, 5600000, 100] } }));
    const answer = check(doc, { routes: ['steel'] });
    expect(answer.findings.map((finding) => finding.code)).toContain('S3D_COORD_LARGE');
    expect(answer.findings.find((finding) => finding.code === 'S3D_COORD_LARGE')).toMatchObject({ severity: 'warning', grade: 'C' });
    expect(answer.findings.find((finding) => finding.code === 'S3D_COORD_LARGE')?.message).toContain('grade C evidence');
    expect(answer.findings.filter((finding) => finding.ruleId.startsWith('S3D-GEN') && finding.severity === 'error')).toEqual([]);
  });

  it('a small model near the origin raises no GEN warning; severity overrides appear as S3D-GEN-15', () => {
    const doc = addMember(profileDocument());
    const answer = check(doc, { routes: ['steel'] });
    expect(answer.findings.filter((finding) => finding.ruleId.startsWith('S3D-GEN') && finding.severity !== 'info')).toEqual([]);
    const raised = apply(profileDocument(), 'set_s3d_profile', { profile: { severity: { 'S3D-GEN-05': 'error' } } });
    const far = addMember(raised, { start: [3_000_000, 0, 0], end: [3_004_000, 0, 0] });
    const overridden = check(far, { routes: ['steel'] });
    expect(overridden.findings.find((finding) => finding.ruleId === 'S3D-GEN-05')?.severity).toBe('error');
    expect(overridden.findings.find((finding) => finding.ruleId === 'S3D-GEN-15')?.ids).toEqual(['S3D-GEN-05']);
  });

  it('pages findings and filters the listing by minSeverity without changing counts', () => {
    const doc = addEquipment(profileDocument(), 'P-101');
    const all = check(doc);
    const page = check(doc, { limit: 1, offset: 1 });
    expect(page.returned).toBe(1);
    expect(page.total).toBe(all.total);
    expect(page.findings[0]).toEqual(all.findings[1]);
    const errors = check(doc, { minSeverity: 'error' });
    expect(errors.findings.every((finding) => finding.severity === 'error')).toBe(true);
    expect(errors.counts).toEqual(all.counts);
    expect(errors.status).toBe(all.status);
  });

  it('layers select the rules that run (L2 only has no mapping-layer finding)', () => {
    const doc = addEquipment(profileDocument(), 'P-101');
    const layered = check(doc, { layers: ['L2'] });
    expect(layered.findings.every((finding) => ['L2', 'meta'].includes(finding.layer))).toBe(true);
  });

  it('scope restricts the check to the objects under a hierarchy node', () => {
    const added = addPlantEquipment(libraryDocument());
    const doc = apply(assignPump(added.doc, added.id).doc, 'set_s3d_profile', {});
    const inside = check(doc, { scope: 'U10', routes: ['equipment'] });
    expect(inside.findings.some((finding) => finding.ruleId === 'S3D-DAT-01')).toBe(true);
    expectRefusal(doc, 'check_s3d_export', { scope: 'P2', routes: ['equipment'] }, 'S3D_ROUTE_EMPTY');
    expectRefusal(doc, 'check_s3d_export', { scope: 'nowhere' }, 'DAT_HIERARCHY_UNKNOWN', 'scope');
  });

  it('refuses without a profile (S3D_PROFILE_MISSING) and with no object on the routes (S3D_ROUTE_EMPTY)', () => {
    expectRefusal(createEmptyDocument(), 'check_s3d_export', {}, 'S3D_PROFILE_MISSING', 'plant.s3d.profile');
    expectRefusal(profileDocument(), 'check_s3d_export', {}, 'S3D_ROUTE_EMPTY');
    expectRefusal(addEquipment(profileDocument(), 'P-101'), 'check_s3d_export', { routes: ['steel'] }, 'S3D_ROUTE_EMPTY');
  });

  it('is pure and read-only: no step, document untouched', () => {
    const doc = addEquipment(profileDocument(), 'P-101');
    const before = JSON.stringify(doc);
    const result = execute(doc, 'check_s3d_export', {});
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.summary).toMatch(/^check_s3d_export: fail - \d+ error/);
  });

  it('counts legacy pipe lines as the piping route', () => {
    const doc = apply(profileDocument(), 'add_pipe_run', {
      points: [
        [0, 0, 400],
        [2000, 0, 400],
      ],
      dn: 50,
      line: 'L-101',
    });
    expect(check(doc).routes).toContain('piping');
    expect(check(doc, { routes: ['piping'] }).routes).toEqual(['piping']);
  });
});
