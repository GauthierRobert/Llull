/** work_package_report branches (HVAC system members, missing members, subtree, object lists) and the ownership / provision / fireproofing dangling findings (S3P-M11). */
import { describe, expect, it } from 'vitest';
import type { CadDocument } from '@core/model/types';
import { withCoordination, getCoordination } from '@aec/systems/coordination/model';
import { integrityFindings } from '@aec/systems/coordination/integrity/findings';
import { apply, data } from '../../../helpers/commandAssertions';
import { scene } from './fixtures';

const s = scene();
const define = (doc: CadDocument, params: Record<string, unknown>): CadDocument => apply(doc, 'define_work_package', params);

interface Row {
  id: string;
  objectIds?: string[];
  missing?: string[];
}
interface Report {
  packages: Row[];
  findings: Array<{ code: string; objectIds: string[] }>;
}

describe('work_package_report branches', () => {
  it('resolves an HVAC system, lists objects of a subtree only, and names a missing space and system', () => {
    let doc = define(define(s.doc, { id: 'CWA-1', kind: 'cwa' }), { id: 'CWP-1', kind: 'cwp', parentId: 'CWA-1' });
    doc = define(doc, { id: 'IWP-A', kind: 'iwp', parentId: 'CWP-1', members: { systems: ['SA-1'], objectIds: [s.wallId] } });
    const sub = data<Report>(doc, 'work_package_report', { packageId: 'CWP-1', includeObjects: true });
    expect(sub.packages.map((row) => row.id)).toEqual(['CWP-1', 'IWP-A']);
    const a = sub.packages.find((row) => row.id === 'IWP-A');
    expect(a?.objectIds).toContain(s.ductId);
    expect(a?.objectIds).toContain(s.wallId);
    doc = apply(doc, 'define_space', { name: 'AREA-1', kind: 'area', box: { min: [-1000, -1000, -1000], max: [8000, 8000, 8000] } });
    doc = define(doc, { id: 'IWP-B', kind: 'iwp', members: { spaceIds: ['AREA-1'], systems: ['SA-1'], objectIds: [s.slabId] } });
    doc = apply(doc, 'delete_space', { spaceId: 'AREA-1' });
    doc = {
      ...doc,
      systems: { ...doc.systems, hvac: { ...doc.systems?.hvac, systems: {} } },
      building: {
        ...doc.building,
        elements: Object.fromEntries(Object.entries(doc.building?.elements ?? {}).filter(([id]) => id !== s.slabId)),
      },
    } as unknown as CadDocument;
    const all = data<Report>(doc, 'work_package_report', {});
    expect(all.packages.find((row) => row.id === 'IWP-A')?.objectIds).toBeUndefined();
    const codes = all.findings.map((finding) => finding.code);
    expect(codes.length).toBeGreaterThan(0);
    const missing = all.findings.filter((finding) => finding.objectIds.some((id) => ['AREA-1', 'SA-1', s.slabId].includes(id)));
    expect(missing.length).toBeGreaterThan(0);
  });
});

describe('work_package_report findings of stored packages', () => {
  it('shortens a long missing list, names a lone missing id, and reports a late empty package and a double assignment', () => {
    const construction = {
      version: 1,
      order: ['IWP-1', 'IWP-2', 'IWP-3'],
      packages: {
        'IWP-1': {
          id: 'IWP-1',
          kind: 'iwp',
          members: { spaceIds: [], systems: [], objectIds: ['g1', 'g2', 'g3', 'g4', 'g5', 'g6', 'g7', s.wallId] },
        },
        'IWP-2': { id: 'IWP-2', kind: 'iwp', members: { spaceIds: [], systems: [], objectIds: ['lone', s.wallId] } },
        'IWP-3': {
          id: 'IWP-3',
          kind: 'iwp',
          plannedStart: '2026-01-01',
          plannedEnd: '2026-02-01',
          members: { spaceIds: [], systems: [], objectIds: [] },
        },
      },
    };
    const doc = { ...s.doc, systems: { ...s.doc.systems, construction } } as unknown as CadDocument;
    const result = data<{ findings: Array<{ code: string; message: string }> }>(doc, 'work_package_report', { asOf: '2026-03-01' });
    const messages = result.findings.map((finding) => `${finding.code} ${finding.message}`).join('\n');
    expect(messages).toContain('and 1 more');
    expect(messages).toContain('lone, which no longer exists');
    expect(messages).toContain('CWP_LATE package IWP-3 was due 2026-02-01 and is 0% complete');
    expect(messages).toContain('CWP_DOUBLE_ASSIGNED');
  });
});

describe('integrity findings for dangling ownership, provisions and fireproofing', () => {
  it('reports an owner record of a deleted object, a provision with no host and fireproofing with no host', () => {
    const coordination = getCoordination(s.doc);
    let doc = withCoordination(s.doc, {
      ...coordination,
      ownership: { version: 1, owners: { 'ghost-1': 'piping' }, active: null, forceReason: null },
    } as never);
    doc = {
      ...doc,
      systems: {
        ...doc.systems,
        penetrations: {
          version: 1,
          order: ['PV-1', 'PV-2', 'PV-3', 'PV-4'],
          provisions: {
            'PV-1': { id: 'PV-1', hostId: 'ghost-host', sourceId: s.runId },
            'PV-2': { id: 'PV-2', hostId: s.wallId, sourceId: 'ghost-service' },
            'PV-3': { id: 'PV-3', hostId: s.wallId, sourceId: s.ductId },
            'PV-4': { id: 'PV-4', hostId: s.wallId, sourceId: s.wallId },
          },
        },
      },
      plant: { ...doc.plant, fireproofing: { order: ['FP-1'], records: { 'FP-1': { id: 'FP-1', hostId: 'ghost-member' } } } },
    } as unknown as CadDocument;
    const found = integrityFindings(doc);
    const messages = found.map((finding) => finding.message).join('\n');
    expect(messages).toContain('discipline owner of ghost-1');
    expect(messages).toContain('host ghost-host');
    expect(messages).toContain('service ghost-service');
    expect(found.filter((finding) => finding.objectIds[0] === 'PV-3' || finding.objectIds[0] === 'PV-4')).toEqual([]);
    expect(messages).toContain('fireproofing FP-1 protects ghost-member');
  });
});
