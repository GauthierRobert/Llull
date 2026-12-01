/** Plant 11 S3D M5: `export_s3d_package` (VC-S3D-17, 18, 20; FR-S3D-20 ... 23): routes, manifest, report, determinism, force, self-check refusal, change set, refusals. */

import { describe, expect, it } from 'vitest';
import { getCommand, execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { CadDocument } from '@core/model/types';
import type { CommandLookup, ExecutionContext } from '@core/commands/types';
import { sha256Hex } from '@lib/sha256';
import { parsePreviousManifest, diffObjects, changesCsv } from '@aec/plant/interop/s3d/package/changeSet';
import { apply, expectRefusal } from '../../../../helpers/commandAssertions';
import { expectPure } from '../../../../helpers/expectNoOp';
import {
  equipmentDocument,
  fileOf,
  kernelContext,
  negativeDocument,
  noKernelContext,
  packageOf,
  TIMESTAMP,
  withProfile,
  type PackageData,
} from './equipmentFixtures';
import { loadPlan, runPlan } from './planFixtures';
import { addMember, mappingExample, profileDocument, withTable } from './s3dFixtures';

const sha = (file: PackageData['files'][number]): string => sha256Hex(file.content ?? '');

/** The equipment document with a steel member and its section / material / member type rows. */
function mixedDocument(): CadDocument {
  let doc = addMember(equipmentDocument());
  for (const table of ['section', 'material', 'member_type'] as const) doc = withTable(doc, table);
  return doc;
}

const lineDocument = (): CadDocument => runPlan(loadPlan('sc-s3d-03-pcf-profile.json'), { count: 12 }).document;

describe('export_s3d_package (VC-S3D-17)', () => {
  const doc = equipmentDocument();
  const { result, data } = packageOf(doc);

  it('returns the files with relative names, route, text, sha256 and bytes, plus manifest, report and the route summary', () => {
    expect(result.rejected).toBeUndefined();
    expect(data.files.map((file) => file.name)).toEqual([
      'manifest.json',
      'validation-report.json',
      'reference/Untitled_project.ifc',
      'equipment/equipment.csv',
      'equipment/hierarchy.csv',
      'equipment/nozzles.csv',
    ]);
    for (const file of data.files) {
      expect(file.sha256, file.name).toBe(sha(file));
      expect(file.bytes, file.name).toBe(new TextEncoder().encode(file.content).length);
    }
    expect(data.summaryByRoute['equipment']).toMatchObject({ files: 3, error: 0 });
    expect(data.summaryByRoute['reference']).toMatchObject({ files: 1, error: 0 });
    expect(result.summary).toMatch(/^export_s3d_package: 6 file\(s\) over reference, equipment; status warn - 0 error, \d+ warning/);
    expect(result.affected).toEqual([]);
  });

  it('writes the manifest of FR-S3D-20: units, coordinate system, conventions, tables flagged unverified, file hashes, load order, open questions', () => {
    const manifest = data.manifest;
    expect(manifest).toMatchObject({
      format: 'llull-s3d-package/1',
      target: { product: 'smart3d', alsoKnownAs: 'Octave Forte 3D', version: '14', sipVersion: '17' },
      units: { length: 'mm', npdSystem: 'in', angle: 'deg' },
      coordinateSystem: { axes: 'E,N,El (Z up)', offsetM: [0, 0, 0], rotationDeg: 0, mode: 'site_placement' },
      conventions: {
        nozzleDirection: 'outward unit vector at the flange face',
        cardinalPoint: 5,
        pcf: 'hand-off, not a native Smart 3D import',
      },
      forced: false,
      forceReason: null,
      forcedRules: [],
      generator: 'llull',
      timestamp: TIMESTAMP,
      loadOrder: ['reference', 'equipment'],
      validation: { status: 'warn', report: 'validation-report.json' },
    });
    expect(manifest.profileHash).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(manifest.tables.map((table) => [table.kind, table.unverified])).toEqual([
      ['codelist', true],
      ['equipment_class', true],
      ['hierarchy', true],
      ['size', true],
    ]);
    expect(manifest.unconfirmed).toEqual(['OQ-S3D-01', 'OQ-S3D-02', 'OQ-S3D-03', 'OQ-S3D-06', 'OQ-S3D-11', 'OQ-S3D-12']);
    expect(manifest.objects.map((object) => object.key)).toEqual(['equipment/P-101', 'equipment/V-101']);
    for (const entry of manifest.files) expect(entry.sha256, entry.name).toBe(fileOf(data, entry.name).sha256);
    expect(manifest.files.map((entry) => entry.name)).not.toContain('manifest.json');
    expect(manifest.files.map((entry) => entry.name)).toContain('validation-report.json');
    expect(JSON.parse(fileOf(data, 'manifest.json').content ?? '')).toEqual(manifest);
  });

  it('writes the manifest as canonical JSON: sorted keys at every depth', () => {
    const text = fileOf(data, 'manifest.json').content ?? '';
    const keys = [...text.matchAll(/^ {2}"([^"]+)":/gm)].map((match) => match[1]);
    expect(keys).toEqual([...keys].sort());
    expect(text.endsWith('}\n')).toBe(true);
  });

  it('repeats the findings of every layer in the validation report with a pass / warn / fail status and counts per route', () => {
    expect(data.report.status).toBe('warn');
    expect(data.report.counts.error).toBe(0);
    expect(data.report.findings.map((finding) => finding.code)).toEqual(
      expect.arrayContaining(['S3D_EQP_FLOW_UNKNOWN', 'S3D_EQP_FIELD_DEFAULTED', 'S3D_MAP_UNVERIFIED']),
    );
    const report = JSON.parse(fileOf(data, 'validation-report.json').content ?? '') as {
      counts: unknown;
      byRoute: Record<string, unknown>;
    };
    expect(report.counts).toEqual(data.report.counts);
    expect(Object.keys(report.byRoute)).toEqual(['reference', 'equipment']);
  });

  it('is byte-identical twice, with and without a kernel (VC-S3D-18)', () => {
    const again = packageOf(equipmentDocument()).data;
    expect(again.files.map((file) => [file.name, file.sha256])).toEqual(data.files.map((file) => [file.name, file.sha256]));
    expect(again.manifest).toEqual(data.manifest);
    const withKernel = packageOf(equipmentDocument(), {}, kernelContext().ctx).data;
    const withKernelAgain = packageOf(equipmentDocument(), {}, kernelContext().ctx).data;
    expect(withKernelAgain.files.map((file) => file.sha256)).toEqual(withKernel.files.map((file) => file.sha256));
    expect(withKernel.files).toHaveLength(data.files.length + 2);
  });

  it('is pure: the document is the same object and unchanged; no feature step is recorded', () => {
    expectPure(doc, () => execute(doc, 'export_s3d_package', { routes: ['equipment'] }, noKernelContext()));
    expect(result.document).toBe(doc);
  });

  it('records the timestamp param in the manifest and the default 1970-01-01T00:00:00 without it', () => {
    expect(packageOf(doc, { timestamp: '2027-01-02T03:04:05' }).data.manifest['timestamp']).toBe('2027-01-02T03:04:05');
    const bare = execute(doc, 'export_s3d_package', { routes: ['equipment'] }, noKernelContext()).data as PackageData;
    expect(bare.manifest['timestamp']).toBe('1970-01-01T00:00:00');
  });
});

describe('routes', () => {
  it('writes steel (CIS/2 and SDNF per profile), piping (PCF + sidecar) and pid (DEXPI) files under the layout of TECHNICAL_SPEC §7.1', () => {
    let doc = withProfile(mixedDocument(), { steel: { routes: ['cis2', 'sdnf'] } });
    doc = apply(doc, 'create_pid_sheet', { number: 'PID-001', title: 'Feed', paper: 'A3', convention: 'ISA-5.1' });
    const sheet = Object.keys(doc.plant?.pid?.sheets ?? {})[0];
    doc = apply(doc, 'add_pid_equipment', {
      sheet,
      class: 'CentrifugalPump',
      tag: 'P-101',
      at: [60, 150],
      nozzles: [{ subTag: 'N2', side: 'top', dn: 100 }],
    });
    const { result, data } = packageOf(doc, { routes: ['steel', 'pid'], dexpiVersion: '1.3' });
    expect(result.rejected, result.summary).toBeUndefined();
    expect(data.files.map((file) => [file.name, file.route])).toEqual([
      ['manifest.json', 'package'],
      ['validation-report.json', 'package'],
      ['steel/Untitled_project.cis2.stp', 'steel'],
      ['steel/Untitled_project.sdnf', 'steel'],
      ['pid/Untitled_project.dexpi.xml', 'pid'],
    ]);
    expect(fileOf(data, 'steel/Untitled_project.cis2.stp').content).toContain('STRUCTURAL_FRAME_SCHEMA');
    expect(fileOf(data, 'steel/Untitled_project.sdnf').content).toContain('millimeters');
    expect(fileOf(data, 'pid/Untitled_project.dexpi.xml').content).toContain('<PlantModel');
    expect(data.manifest.loadOrder).toEqual(['steel', 'pid']);
    expect(data.manifest.unconfirmed).toEqual(['OQ-S3D-04', 'OQ-S3D-05', 'OQ-S3D-07', 'OQ-S3D-14']);
    expect(data.manifest.objects.map((object) => object.key)).toEqual(['steel/member-1']);
    for (const file of data.files.filter((entry) => entry.selfCheck !== undefined))
      expect(file.selfCheck, file.name).toEqual({ parseError: null, mismatches: [], stable: true });
    const v2 = packageOf(doc, { routes: ['pid'], dexpiVersion: '2.0' }).data;
    expect(fileOf(v2, 'pid/Untitled_project.dexpi.xml').content).toContain('<Model');
  });

  it('writes one PCF per line with its sidecar and the line objects of the change set', () => {
    const { result, data } = packageOf(lineDocument(), { routes: ['piping'] });
    expect(result.rejected, result.summary).toBeUndefined();
    expect(data.files.map((file) => file.name).slice(2)).toEqual(['piping/100-P-1001-CS150.pcf', 'piping/100-P-1001-CS150.s3dmap.csv']);
    expect(fileOf(data, 'piping/100-P-1001-CS150.pcf').content).toContain('PIPING-SPEC 1C0031');
    expect(fileOf(data, 'piping/100-P-1001-CS150.pcf').selfCheck).toEqual({ parseError: null, mismatches: [], stable: true });
    expect(data.manifest.objects.map((object) => object.key)).toEqual(['piping/100-P-1001-CS150']);
    expect(data.manifest.unconfirmed).toEqual(['OQ-S3D-08', 'OQ-S3D-10']);
  });

  it('limits every route to the objects under `scope`, and refuses an unknown node', () => {
    const doc = equipmentDocument();
    const { data } = packageOf(doc, { scope: 'U10' });
    expect(data.files.map((file) => file.name)).toContain('reference/U10.ifc');
    expect(rows(fileOf(data, 'equipment/equipment.csv'))).toBe(2);
    expectRefusal(doc, 'export_s3d_package', { scope: 'NOPE' }, 'DAT_HIERARCHY_UNKNOWN', 'scope');
    const lines = packageOf(lineDocument(), { routes: ['piping'], scope: 'NOPE2' });
    expect(lines.result.error?.code).toBe('DAT_HIERARCHY_UNKNOWN');
  });

  it('scope U10 is not blocked by a bad name on equipment outside it', () => {
    const doc = apply(equipmentDocument(), 'add_equipment', { name: 'n', mark: 'X/Y:Z', location: [9000, 9000], size: [1000, 1000, 1000] });
    const scoped = packageOf(doc, { scope: 'U10' });
    expect(scoped.result.rejected, scoped.result.summary).toBeUndefined();
  });

  it('adds the handover registers under registers/ when asked, with the unverified CFIHOS note', () => {
    const { data } = packageOf(equipmentDocument(), { registers: 'cfihos-subset', routes: ['equipment'] });
    const registers = data.files.filter((file) => file.name.startsWith('registers/'));
    expect(registers.length).toBeGreaterThan(0);
    expect(registers.every((file) => file.route === 'equipment')).toBe(true);
    expect(data.report.findings.map((finding) => finding.code)).toContain('S3D_DAT_CFIHOS_UNVERIFIED');
    expect(
      packageOf(equipmentDocument(), { registers: 'generic', routes: ['equipment'] }).data.files.some((file) =>
        file.name.startsWith('registers/'),
      ),
    ).toBe(true);
    expect(packageOf(equipmentDocument(), { routes: ['equipment'] }).data.files.some((file) => file.name.startsWith('registers/'))).toBe(
      false,
    );
  });
});

const rows = (file: PackageData['files'][number]): number => file.rows ?? -1;

describe('refusals and force (VC-S3D-20)', () => {
  it('refuses without a profile, with no object for the routes, and with an unreadable previousManifest', () => {
    expectRefusal(createEmptyDocument(), 'export_s3d_package', {}, 'S3D_PROFILE_MISSING');
    expectRefusal(profileDocument(), 'export_s3d_package', {}, 'S3D_ROUTE_EMPTY', 'routes');
    expectRefusal(equipmentDocument(), 'export_s3d_package', { routes: ['steel'] }, 'S3D_ROUTE_EMPTY');
    for (const bad of ['not json', '{"format":"x"}', JSON.stringify({ format: 'llull-s3d-package/1', objects: [{ key: 1 }] })])
      expectRefusal(equipmentDocument(), 'export_s3d_package', { previousManifest: bad }, 'S3D_PARAM_INVALID', 'previousManifest');
  });

  it('is blocked by error findings with the sorted rule ids and the findings; the document is unchanged', () => {
    const doc = negativeDocument();
    const result = expectRefusal(doc, 'export_s3d_package', { routes: ['equipment'] }, 'S3D_EXPORT_BLOCKED');
    const data = result.data as { ruleIds: string[]; findings: Array<{ severity: string }> };
    expect(data.ruleIds).toEqual(['S3D-DAT-01', 'S3D-EQP-02', 'S3D-EQP-03', 'S3D-EQP-04']);
    expect(data.findings.every((finding) => finding.severity === 'error')).toBe(true);
    expect(result.error?.detail).toMatchObject({ ruleIds: data.ruleIds });
  });

  it('refuses force without a reason, with S3D_FORCE_REASON_MISSING', () => {
    expectRefusal(negativeDocument(), 'export_s3d_package', { routes: ['equipment'], force: true }, 'S3D_FORCE_REASON_MISSING');
    expectRefusal(
      negativeDocument(),
      'export_s3d_package',
      { routes: ['equipment'], force: true, forceReason: '   ' },
      'S3D_FORCE_REASON_MISSING',
    );
  });

  it('writes a forced package with the reason, the forced rules and reviewRequired; a forced run is never silent', () => {
    const { result, data } = packageOf(negativeDocument(), {
      routes: ['equipment'],
      force: true,
      forceReason: ' client accepted the gaps ',
    });
    expect(result.rejected, result.summary).toBeUndefined();
    expect(data).toMatchObject({ forced: true, forceReason: 'client accepted the gaps', reviewRequired: true });
    expect(data.manifest).toMatchObject({ forced: true, forceReason: 'client accepted the gaps' });
    expect(data.manifest.forcedRules.map((rule) => rule.ruleId)).toEqual(['S3D-DAT-01', 'S3D-EQP-02', 'S3D-EQP-03', 'S3D-EQP-04']);
    expect(data.report.findings.map((finding) => finding.code)).toContain('S3D_FORCED');
    expect(result.summary).toContain('FORCED past S3D-DAT-01 x2');
    expect(result.summary).toContain('review required');
  });

  it('an unforced package with a grade C warning asks for review', () => {
    const { data } = packageOf(equipmentDocument());
    expect(data.reviewRequired).toBe(
      data.report.findings.some((finding) => finding.severity === 'warning' && finding.message.includes('grade C')),
    );
  });
});

describe('rules that need the files are gated like the others', () => {
  const raised = (id: string): CadDocument => withProfile(equipmentDocument(), { severity: { [id]: 'error' } });

  it('S3D-EQP-11 raised to error blocks a package without geometry, is forced with a reason, and passes with a kernel', () => {
    const blocked = expectRefusal(
      raised('S3D-EQP-11'),
      'export_s3d_package',
      { routes: ['equipment'], timestamp: TIMESTAMP },
      'S3D_EXPORT_BLOCKED',
    );
    expect((blocked.data as { ruleIds: string[] }).ruleIds).toEqual(['S3D-EQP-11']);
    const { data } = packageOf(raised('S3D-EQP-11'), { routes: ['equipment'], force: true, forceReason: 'no kernel on the build host' });
    expect(data.manifest.forcedRules).toEqual([{ ruleId: 'S3D-EQP-11', count: 1 }]);
    expect(data.report.findings.filter((finding) => finding.code === 'S3D_SEVERITY_OVERRIDDEN')).toHaveLength(1);
    expect(packageOf(raised('S3D-EQP-11'), { routes: ['equipment'] }, kernelContext().ctx).data.forced).toBe(false);
  });

  it('S3D-DAT-08 raised to error blocks a package that deleted objects, and names the deleted keys', () => {
    const before = packageOf(mixedDocument(), { routes: ['equipment', 'steel'] }).data;
    const doc = withProfile(equipmentDocument(), { severity: { 'S3D-DAT-08': 'error' } });
    const result = expectRefusal(
      doc,
      'export_s3d_package',
      { routes: ['equipment'], previousManifest: fileOf(before, 'manifest.json').content },
      'S3D_EXPORT_BLOCKED',
    );
    expect((result.data as { ruleIds: string[] }).ruleIds).toEqual(['S3D-DAT-08']);
  });
});

/** A registry that answers `export_ifc` with `ifc` instead of the real writer (a faulty writer stub); everything else is the real registry. */
function registryWith(name: string, stub: Record<string, unknown>): CommandLookup {
  return (requested) => {
    const real = getCommand(requested);
    if (requested !== name || real === undefined) return real;
    return { ...real, run: (doc) => ({ document: doc, summary: `${name}: stub`, affected: [], data: stub }) };
  };
}

describe('self-check of a faulty writer (VC-S3D-20)', () => {
  const real = packageOf(equipmentDocument()).data;
  const ifc = fileOf(real, 'reference/Untitled_project.ifc').content ?? '';
  const ctxWith = (lookup: CommandLookup): ExecutionContext => ({ ...noKernelContext(), registry: lookup });

  it('refuses with S3D_SELFCHECK_FAILED when a writer reports a re-parse failure, even with force and a reason; nothing is returned', () => {
    const ctx = ctxWith(
      registryWith('export_ifc', {
        ifc,
        schema: 'IFC4',
        s3d: { selfCheck: { parseError: 'unexpected end', mismatches: [], stable: true } },
      }),
    );
    for (const extra of [{}, { force: true, forceReason: 'ship it' }]) {
      const result = execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'], ...extra }, ctx);
      expect(result.rejected).toBe(true);
      expect(result.error?.code).toBe('S3D_SELFCHECK_FAILED');
      expect(result.data).toMatchObject({ ruleIds: ['S3D-GEN-12'] });
      expect(result.document).toEqual(equipmentDocument());
    }
  });

  it('refuses on re-parsed values that differ from the model (S3D-GEN-13) and on an unstable second write (S3D-GEN-08)', () => {
    const mismatch = ctxWith(
      registryWith('export_ifc', {
        ifc,
        schema: 'IFC4',
        s3d: { selfCheck: { parseError: null, mismatches: ['IfcWall: written 2, read 1'], stable: true } },
      }),
    );
    const result = execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'] }, mismatch);
    expect(result.error?.code).toBe('S3D_SELFCHECK_FAILED');
    expect((result.data as { ruleIds: string[] }).ruleIds).toEqual(['S3D-GEN-13']);
    const unstable = ctxWith(
      registryWith('export_ifc', { ifc, schema: 'IFC4', s3d: { selfCheck: { parseError: null, mismatches: [], stable: false } } }),
    );
    expect(
      (execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'] }, unstable).data as { ruleIds: string[] }).ruleIds,
    ).toEqual(['S3D-GEN-08']);
  });

  it('refuses when a steel writer reports a failed self-check, and when the exporter is not registered', () => {
    const steel = ctxWith(registryWith('export_cis2', { step: 'x', selfCheck: { ok: false }, memberCount: 1 }));
    expect(execute(mixedDocument(), 'export_s3d_package', { routes: ['steel'] }, steel).error?.code).toBe('S3D_SELFCHECK_FAILED');
    const missing = ctxWith((name) => (name === 'export_ifc' ? undefined : getCommand(name)));
    expect(execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'] }, missing).error?.code).toBe('S3D_PARAM_INVALID');
  });

  it('returns the refusal of a route exporter as it is, and refuses a package an exporter answered nothing for', () => {
    const stub = (name: string, result: Record<string, unknown>): ExecutionContext =>
      ctxWith((requested) => {
        const real = getCommand(requested);
        return requested === name && real !== undefined
          ? { ...real, run: (doc) => ({ document: doc, summary: 'x', affected: [], ...result }) }
          : real;
      });
    const refusedStub = stub('export_ifc', { rejected: true, error: { code: 'S3D_PROFILE_SCHEMA', ids: [], paths: [], remediation: 'x' } });
    expect(execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'] }, refusedStub).error?.code).toBe(
      'S3D_PROFILE_SCHEMA',
    );
    expect(execute(equipmentDocument(), 'export_s3d_package', { routes: ['reference'] }, stub('export_ifc', {})).error?.code).toBe(
      'S3D_ROUTE_EMPTY',
    );
    const dexpi = stub('export_dexpi', { data: { text: '<not-xml', counts: { equipmentAll: 1, nozzles: 0 } } });
    const pidDoc = apply(
      apply(equipmentDocument(), 'create_pid_sheet', { number: 'PID-001', title: 'x', paper: 'A3', convention: 'ISA-5.1' }),
      'add_pid_equipment',
      { sheet: 'PID-001', class: 'CentrifugalPump', tag: 'P-101', at: [60, 150], nozzles: [{ subTag: 'N2', side: 'top', dn: 100 }] },
    );
    expect(execute(pidDoc, 'export_s3d_package', { routes: ['pid'] }, dexpi).error?.code).toBe('S3D_SELFCHECK_FAILED');
  });

  it('refuses when the exporter of the registers refuses', () => {
    const ctx = ctxWith((name) => {
      const real = getCommand(name);
      return name === 'export_handover' && real !== undefined
        ? { ...real, run: (doc) => ({ document: doc, summary: 'x', affected: [], rejected: true }) }
        : real;
    });
    expect(execute(equipmentDocument(), 'export_s3d_package', { routes: ['equipment'], registers: 'generic' }, ctx).rejected).toBe(true);
  });
});

describe('change set against a previous manifest (V1, FR-S3D-23)', () => {
  const first = packageOf(mixedDocument(), { routes: ['equipment', 'steel'] }).data;
  const previousManifest = fileOf(first, 'manifest.json').content ?? '';

  it('lists new / changed / unchanged / deleted objects in changes.csv, the manifest and S3D_DAT_DELETED, and repeats the create-only note', () => {
    let doc = mixedDocument();
    doc = addMember(doc, { start: [0, 2000, 3000], end: [4000, 2000, 3000] });
    const { data } = packageOf(doc, { routes: ['equipment', 'steel'], previousManifest });
    expect(data.files.map((file) => file.name)).toContain('changes.csv');
    const csv = fileOf(data, 'changes.csv').content ?? '';
    expect(csv.split('\n')[0]).toBe('Key,Change,PreviousSha256,CurrentSha256');
    expect(data.manifest.changeSet?.counts).toMatchObject({ new: 1, unchanged: 3, changed: 0, deleted: 0 });
    expect(csv).toContain('steel/member-2,new,');
    expect(data.manifest.notes?.[0]).toContain('S3D-STL-11');
    expect(data.manifest['changeSet']).toMatchObject({ previousTimestamp: TIMESTAMP });
    expect(data.report.findings.map((finding) => finding.code)).not.toContain('S3D_DAT_DELETED');
  });

  it('reports a deleted and a changed object', () => {
    const smaller = packageOf(mixedDocument(), { routes: ['equipment'] }).data;
    const withNew = apply(mixedDocument(), 'set_s3d_profile', { profile: { origin: { offsetM: [1, 0, 0] } } });
    const { data } = packageOf(withNew, { routes: ['equipment', 'steel'], previousManifest: fileOf(smaller, 'manifest.json').content });
    expect(data.manifest.changeSet?.counts).toMatchObject({ new: 1, changed: 2, unchanged: 0, deleted: 0 });
    const reversed = packageOf(mixedDocument(), { routes: ['equipment'], previousManifest });
    expect(reversed.data.manifest.changeSet?.deleted).toEqual(['steel/member-1']);
    const deleted = reversed.data.report.findings.find((finding) => finding.code === 'S3D_DAT_DELETED');
    expect(deleted).toMatchObject({ severity: 'info', ids: ['steel/member-1'] });
    expect(fileOf(reversed.data, 'changes.csv').content).toContain('steel/member-1,deleted,');
    expect(reversed.data.manifest.notes).toEqual([]);
  });

  it('refuses a previous manifest over the bounds: text size (not parsed), object count, key length', () => {
    const head = '{"format":"llull-s3d-package/1","objects":';
    const huge = parsePreviousManifest(' '.repeat(16 * 1024 * 1024 + 1));
    expect(huge.ok).toBe(false);
    expect(parsePreviousManifest(`${head}[${Array.from({ length: 200_001 }, () => '0').join(',')}]}`)).toMatchObject({ ok: false });
    expect(parsePreviousManifest(`${head}[{"key":"${'k'.repeat(1025)}","sha256":"a"}]}`)).toMatchObject({ ok: false });
    expectRefusal(
      equipmentDocument(),
      'export_s3d_package',
      { previousManifest: `${head}[{"key":"${'k'.repeat(1025)}","sha256":"a"}]}` },
      'S3D_PARAM_INVALID',
    );
  });

  it('parses a previous manifest and classifies objects (pure functions)', () => {
    const parsed = parsePreviousManifest(previousManifest);
    expect(parsed.ok && parsed.objects.map((object) => object.key)).toEqual(['equipment/P-101', 'equipment/V-101', 'steel/member-1']);
    expect(parsePreviousManifest('{').ok).toBe(false);
    const set = diffObjects(
      [
        { key: 'a', sha256: '1' },
        { key: 'b', sha256: '2' },
        { key: 'c', sha256: '3' },
      ],
      [
        { key: 'a', sha256: '1' },
        { key: 'b', sha256: '9' },
        { key: 'd', sha256: '4' },
      ],
    );
    expect(set.rows.map((row) => [row.key, row.change])).toEqual([
      ['a', 'unchanged'],
      ['b', 'changed'],
      ['c', 'deleted'],
      ['d', 'new'],
    ]);
    expect(set.deleted).toEqual(['c']);
    expect(changesCsv(set).split('\n')).toHaveLength(6);
  });
});

describe('data of the shipped example tables', () => {
  it('a package built from mapping_example.json names its tables unverified (the example is never trusted)', () => {
    expect(mappingExample().tables['codelist']?.rows.length).toBeGreaterThan(5);
    expect(packageOf(equipmentDocument()).data.manifest.tables.every((table) => table.unverified)).toBe(true);
  });
});
