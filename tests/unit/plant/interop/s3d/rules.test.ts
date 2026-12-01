/** Plant 11 S3D M1: rules S3D-GEN-01..15 and S3D-DAT-01..08 (VC-S3D-03, 15; FR-S3D-06, 18, 24, 25), the engine, the gate and the checker port. */

import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply } from '../../../../helpers/commandAssertions';
import { boxOf, mmDocument, step } from '../../../materials/support';
import { addEquipment as addPlantEquipment, assignPump, libraryDocument, withData } from '../../data/dataFixtures';
import { ALL_S3D_RULES } from '@aec/plant/interop/s3d/rules/catalog';
import { countFindings, effectiveSeverity, runRules, sortFindings, sortedPage, statusOf } from '@aec/plant/interop/s3d/rules/engine';
import { exportGate, selfCheckGate } from '@aec/plant/interop/s3d/rules/gate';
import type { S3dFinding, S3dRoute, S3dRuleView, WrittenFile } from '@aec/plant/interop/s3d/rules/types';
import { runS3dChecks } from '@aec/plant/interop/s3d/view';
import { naturalCompare } from '@aec/plant/data/naturalSort';
import { ruleViewOf } from '@aec/plant/interop/s3d/views/objects';
import { addEquipment, addMember, mappingExample, profileDocument, withTable } from './s3dFixtures';

const ALL: S3dRoute[] = ['reference', 'steel', 'piping', 'equipment', 'pid'];

function hits(
  doc: CadDocument,
  id: string,
  routes: S3dRoute[] = ALL,
  extra: Partial<S3dRuleView> = {},
): ReturnType<(typeof ALL_S3D_RULES)[number]['check']> {
  const rule = ALL_S3D_RULES.find((candidate) => candidate.id === id);
  if (rule === undefined) throw new Error(`no rule ${id}`);
  return rule.check({ ...ruleViewOf(doc, routes), ...extra });
}

const file = (name: string, selfCheck: Partial<WrittenFile['selfCheck']> = {}, content = '', meta?: unknown): WrittenFile => ({
  name,
  route: 'reference',
  format: 'ifc',
  content,
  selfCheck: { parseError: null, mismatches: [], stable: true, ...selfCheck },
  ...(meta === undefined ? {} : { meta }),
});

describe('S3D-GEN rules', () => {
  it('GEN-01: no profile is a hit, a profile is not', () => {
    expect(hits(createEmptyDocument(), 'S3D-GEN-01')).toHaveLength(1);
    expect(hits(profileDocument(), 'S3D-GEN-01')).toEqual([]);
  });

  it('GEN-02: an undeclared unit of a written file is reported', () => {
    const doc = profileDocument();
    expect(
      hits(doc, 'S3D-GEN-02', ALL, {
        written: [file('a.ifc', {}, '', { unitDeclared: false }), file('b.ifc', {}, '', { unitDeclared: true })],
      }).map((hit) => hit.ids),
    ).toEqual([['a.ifc']]);
    expect(hits({ ...doc, units: 'km' } as unknown as CadDocument, 'S3D-GEN-02')).toHaveLength(1);
  });

  it('GEN-03 / VC-S3D-03: a plant offset of 512 km, 5600 km reaches the coordinate limit; rotation and mode none are honoured', () => {
    const doc = addEquipment(profileDocument({ origin: { offsetM: [512000, 5600000, 100] } }), 'P-101');
    const [hit] = hits(doc, 'S3D-GEN-03');
    expect(hit?.message).toContain('5600');
    expect(hits(addEquipment(profileDocument(), 'P-101'), 'S3D-GEN-03')).toEqual([]);
    expect(
      hits(addEquipment(profileDocument({ origin: { offsetM: [512000, 5600000, 100], mode: 'none' } }), 'P-101'), 'S3D-GEN-03'),
    ).toEqual([]);
    expect(hits(addEquipment(profileDocument({ origin: { offsetM: [90000, 0, 0], rotationDeg: 90 } }), 'P-101'), 'S3D-GEN-03')).toEqual([]);
    expect(
      hits(
        addEquipment(profileDocument({ origin: { offsetM: [90000, 0, 0], rotationDeg: 90 }, coordinateLimitM: 50 }), 'P-101'),
        'S3D-GEN-03',
      ),
    ).toHaveLength(1);
  });

  it('GEN-04 / GEN-05: a 1 m model in a metre profile is suspect; a far model with a zero offset is undeclared', () => {
    const small = addEquipment(profileDocument({ units: { length: 'm' } }), 'P-101');
    expect(hits(small, 'S3D-GEN-04')).toHaveLength(1);
    expect(hits(addEquipment(profileDocument(), 'P-101'), 'S3D-GEN-04')).toEqual([]);
    const far = addEquipment(profileDocument(), 'P-101', 2_000_000);
    expect(hits(far, 'S3D-GEN-05')).toHaveLength(1);
    expect(hits(addEquipment(profileDocument({ origin: { offsetM: [1, 0, 0] } }), 'P-101', 2_000_000), 'S3D-GEN-05')).toEqual([]);
    expect(hits(profileDocument(), 'S3D-GEN-04')).toEqual([]);
  });

  it('GEN-06 / GEN-07 / VC-S3D-15: forbidden character, trailing space, 31-character names (grouped by text)', () => {
    let doc = addEquipment(profileDocument(), 'P*101');
    doc = withTable(doc, 'hierarchy', [{ llullNode: 'U10', s3dSystemPath: `Demo plant\\Area 1 \\${'U'.repeat(31)}` }]);
    const chars = hits(doc, 'S3D-GEN-06');
    expect(chars.map((hit) => hit.message).sort()).toEqual(['name "Area 1 " has a leading or trailing space', 'name "P*101" contains "*"']);
    const length = hits(doc, 'S3D-GEN-07');
    expect(length).toHaveLength(1);
    expect(length[0]?.message).toContain('31 characters');
    expect(hits(doc, 'S3D-GEN-06', ['steel'])).toHaveLength(1);
    expect(hits(addEquipment(profileDocument(), 'P-101'), 'S3D-GEN-06')).toEqual([]);
    expect(hits(createEmptyDocument(), 'S3D-GEN-06')).toEqual([]);
    expect(hits(createEmptyDocument(), 'S3D-GEN-07')).toEqual([]);
  });

  it('GEN-08 / 12 / 13: written-file self-check results become hits; GEN-12 and GEN-13 are unforceable', () => {
    const doc = profileDocument();
    const written = [
      file('a.ifc', { stable: false }),
      file('b.ifc', { parseError: 'bad header' }),
      file('c.ifc', { mismatches: ['products 3 != 4'] }),
      file('d.ifc'),
    ];
    expect(hits(doc, 'S3D-GEN-08', ALL, { written }).map((hit) => hit.ids?.[0])).toEqual(['a.ifc']);
    expect(hits(doc, 'S3D-GEN-12', ALL, { written }).map((hit) => hit.ids?.[0])).toEqual(['b.ifc']);
    expect(hits(doc, 'S3D-GEN-13', ALL, { written }).map((hit) => hit.ids?.[0])).toEqual(['c.ifc']);
    expect(ALL_S3D_RULES.filter((rule) => rule.unforceable).map((rule) => rule.id)).toEqual(['S3D-GEN-12', 'S3D-GEN-13']);
  });

  it('GEN-09: export-controlled material is a hit unless the export is confirmed', () => {
    const base = step(mmDocument(), 'define_material_record', {
      id: 'itar',
      designation: 'X',
      specs: [],
      licence: 'company-proprietary',
      exportMarking: { regime: 'ITAR' },
    });
    const { doc } = boxOf(base, 'itar');
    expect(hits(doc, 'S3D-GEN-09')[0]?.ids).toEqual(['itar']);
    expect(hits(doc, 'S3D-GEN-09', ALL, { exportControlConfirmed: true })).toEqual([]);
    expect(hits(profileDocument(), 'S3D-GEN-09')).toEqual([]);
  });

  it('GEN-10 / GEN-11: unused rows are info, an unverified table of a run route is a warning', () => {
    let doc = addMember(profileDocument());
    doc = withTable(doc, 'section', mappingExample().tables['section']?.rows, true);
    doc = withTable(doc, 'material', mappingExample().tables['material']?.rows, true);
    expect(hits(doc, 'S3D-GEN-10', ['steel']).map((hit) => hit.message)).toEqual([
      expect.stringContaining('1 section row(s) are never used'),
    ]);
    expect(hits(doc, 'S3D-GEN-10', ['piping'])).toEqual([]);
    expect(hits(doc, 'S3D-GEN-11', ['steel']).map((hit) => hit.paths?.[0])).toEqual(['tables.section', 'tables.material']);
    expect(hits(doc, 'S3D-GEN-11', ['piping'])).toEqual([]);
    expect(
      hits(withTable(addMember(profileDocument()), 'section', mappingExample().tables['section']?.rows, false), 'S3D-GEN-11', ['steel']),
    ).toEqual([]);
  });

  it('GEN-10 follows spec and equipment classes; member_type roles', () => {
    let doc = withTable(profileDocument(), 'spec');
    expect(hits(doc, 'S3D-GEN-10', ['piping'])).toHaveLength(1);
    doc = withTable(doc, 'equipment_class');
    expect(hits(doc, 'S3D-GEN-10', ['equipment'])).toHaveLength(1);
    expect(hits(withTable(addMember(profileDocument(), { role: 'beam' }), 'member_type'), 'S3D-GEN-10', ['steel'])[0]?.message).toContain(
      '2 member_type',
    );
  });

  it('GEN-14 reports forced rules; GEN-15 is raised by the engine', () => {
    const doc = profileDocument();
    expect(hits(doc, 'S3D-GEN-14')).toEqual([]);
    expect(hits(doc, 'S3D-GEN-14', ALL, { forcedRules: [{ ruleId: 'S3D-STL-01', count: 4 }] })[0]?.message).toContain('S3D-STL-01 x4');
    const raised = apply(doc, 'set_s3d_profile', { profile: { severity: { 'S3D-GEN-03': 'info' } } });
    const findings = runRules(ALL_S3D_RULES, ruleViewOf(raised, ['equipment']));
    expect(findings.filter((finding) => finding.ruleId === 'S3D-GEN-15').map((finding) => finding.ids)).toEqual([['S3D-GEN-03']]);
  });
});

describe('S3D-DAT rules', () => {
  const scene = (): { doc: CadDocument; id: string } => {
    const added = addPlantEquipment(libraryDocument());
    return { doc: apply(assignPump(added.doc, added.id).doc, 'set_s3d_profile', {}), id: added.id };
  };

  it('DAT-01 / VC-S3D-15: a hierarchy node without a row is an error; a row on the node or an ancestor clears it; unclassified equipment is reported', () => {
    const { doc } = scene();
    expect(hits(doc, 'S3D-DAT-01', ['equipment']).map((hit) => hit.message)).toEqual([expect.stringContaining('S1/P1/U10')]);
    expect(
      hits(withTable(doc, 'hierarchy', [{ llullNode: 'U10', s3dSystemPath: 'Demo plant\\Area 1\\U10' }]), 'S3D-DAT-01', ['equipment']),
    ).toEqual([]);
    expect(hits(withTable(doc, 'hierarchy', [{ llullNode: 'S1/P1', s3dSystemPath: 'Demo plant' }]), 'S3D-DAT-01', ['equipment'])).toEqual(
      [],
    );
    const loose = addEquipment(profileDocument(), 'P-102');
    expect(hits(loose, 'S3D-DAT-01', ['equipment'])[0]?.message).toContain('no plant object');
  });

  it('DAT-02: equipment above unit level warns', () => {
    const added = addPlantEquipment(libraryDocument());
    const doc = withData(assignPump(added.doc, added.id).doc, (data) => {
      const object = data.objects[data.objectOrder[0] as string];
      const plant = Object.values(data.hierarchy).find((node) => node.kind === 'plant');
      return object === undefined || plant === undefined
        ? data
        : { ...data, objects: { ...data.objects, [object.id]: { ...object, hierarchyId: plant.id } } };
    });
    expect(hits(doc, 'S3D-DAT-02', ['equipment'])).toHaveLength(1);
    expect(hits(scene().doc, 'S3D-DAT-02', ['equipment'])).toEqual([]);
  });

  it('DAT-03 / DAT-04: a duplicate tag is its own rule, other failing plant-data findings are DAT-04 with their source code', () => {
    const { doc } = scene();
    const duplicated = withData(doc, (data) => {
      const [first] = data.objectOrder;
      const object = data.objects[first as string];
      if (object === undefined) return data;
      return { ...data, objects: { ...data.objects, copy: { ...object, id: 'copy' } }, objectOrder: [...data.objectOrder, 'copy'] };
    });
    const [duplicate] = hits(duplicated, 'S3D-DAT-03', ['equipment']);
    expect(duplicate?.sourceCode).toBe('DAT_TAG_DUPLICATE');
    expect(hits(duplicated, 'S3D-DAT-04', ['equipment']).map((hit) => hit.sourceCode)).not.toContain('DAT_TAG_DUPLICATE');
    expect(hits(doc, 'S3D-DAT-03', ['equipment'])).toEqual([]);
    const orphan = withData(doc, (data) => {
      const object = data.objects[data.objectOrder[0] as string];
      return object === undefined ? data : { ...data, objects: { ...data.objects, [object.id]: { ...object, hierarchyId: 'gone' } } };
    });
    expect(hits(orphan, 'S3D-DAT-04', ['equipment']).length).toBeGreaterThan(0);
  });

  it('DAT-05: an unverified property value warns', () => {
    const { doc } = scene();
    const marked = withData(doc, (data) => {
      const object = data.objects[data.objectOrder[0] as string];
      return object === undefined
        ? data
        : {
            ...data,
            objects: { ...data.objects, [object.id]: { ...object, provenance: { Description: { source: 'agent', unverified: true } } } },
          };
    });
    expect(hits(marked, 'S3D-DAT-05', ['equipment'])[0]?.paths?.[0]).toContain('.Description');
    expect(hits(doc, 'S3D-DAT-05', ['equipment'])).toEqual([]);
  });

  it('DAT-06: the manifest needs units, coordinate system, NPD system, conventions and hashed files', () => {
    const doc = profileDocument();
    const manifest = (content: unknown): WrittenFile => ({
      ...file('manifest.json', {}, typeof content === 'string' ? content : JSON.stringify(content)),
      format: 'json',
    });
    const good = { units: { npdSystem: 'in' }, coordinateSystem: {}, conventions: {}, files: [{ name: 'a', sha256: 'x' }] };
    expect(hits(doc, 'S3D-DAT-06', ['equipment'], { written: [manifest(good)] })).toEqual([]);
    expect(hits(doc, 'S3D-DAT-06', ['equipment'])).toEqual([]);
    expect(
      hits(doc, 'S3D-DAT-06', ['equipment'], { written: [manifest({ units: {}, files: [{ name: 'a' }] })] }).map((hit) => hit.message),
    ).toEqual([
      expect.stringContaining('coordinateSystem, conventions, units.npdSystem'),
      expect.stringContaining('1 manifest file entry has no name or sha256'),
    ]);
    expect(hits(doc, 'S3D-DAT-06', ['equipment'], { written: [manifest('{oops')] })[0]?.message).toContain('not a JSON object');
  });

  it('DAT-07 / DAT-08: the register and the deleted keys are info hits from the written files', () => {
    const doc = profileDocument();
    expect(hits(doc, 'S3D-DAT-07', ['equipment'], { written: [file('registers/tags.csv')] })).toHaveLength(1);
    expect(hits(doc, 'S3D-DAT-07', ['equipment'])).toEqual([]);
    expect(hits(doc, 'S3D-DAT-08', ['equipment'], { written: [file('changes.csv', {}, '', { deleted: ['P-9'] })] })[0]?.ids).toEqual([
      'P-9',
    ]);
    expect(hits(doc, 'S3D-DAT-08', ['equipment'], { written: [file('changes.csv')] })).toEqual([]);
  });

  it('a hierarchy scope limits the rules to the objects under it', () => {
    const { doc, id } = scene();
    const scoped = (ids: string[]): number => hits(doc, 'S3D-DAT-01', ['equipment'], { scope: new Set(ids) }).length;
    expect(scoped([id])).toBe(1);
    expect(scoped(['nothing'])).toBe(0);
  });
});

describe('engine, gate and checker port', () => {
  const finding = (over: Partial<S3dFinding>): S3dFinding => ({
    ruleId: 'S3D-STL-01',
    code: 'X',
    severity: 'error',
    layer: 'L3',
    grade: 'L',
    routes: ['steel'],
    unforceable: false,
    ids: [],
    paths: [],
    message: 'm',
    fixHint: 'h',
    ...over,
  });

  it('sortedPage gives every page of the full order: severity, first route, rule id, natural first id, first path', () => {
    const severities = ['info', 'error', 'warning'] as const;
    const findings = Array.from({ length: 60 }, (_, k) =>
      finding({
        severity: severities[k % 3] as S3dFinding['severity'],
        routes: k % 4 === 0 ? ['piping', 'steel'] : k % 4 === 1 ? ['reference'] : ['equipment'],
        ruleId: `S3D-R-${k % 5}`,
        ids: k % 7 === 0 ? [] : [`P-${(k * 37) % 23}`],
        paths: [`p${k % 2}`],
      }),
    );
    const sorted = sortFindings(findings);
    expect(sorted).toHaveLength(60);
    expect(sortedPage(findings, 0, 1)[0]).toBe(sorted[0]);
    const severityRank = { error: 0, warning: 1, info: 2 } as const;
    const routes = ['reference', 'steel', 'piping', 'equipment', 'pid'];
    const firstRoute = (f: S3dFinding): number => Math.min(...f.routes.map((route) => routes.indexOf(route)));
    const reference = [...findings].sort(
      (a, b) =>
        severityRank[a.severity] - severityRank[b.severity] ||
        firstRoute(a) - firstRoute(b) ||
        (a.ruleId < b.ruleId ? -1 : a.ruleId > b.ruleId ? 1 : 0) ||
        naturalCompare(a.ids[0] ?? '', b.ids[0] ?? '') ||
        ((a.paths[0] ?? '') < (b.paths[0] ?? '') ? -1 : (a.paths[0] ?? '') > (b.paths[0] ?? '') ? 1 : 0),
    );
    expect(sorted).toEqual(reference);
    expect(sorted[0]?.severity).toBe('error');
    for (const [offset, limit] of [
      [0, 7],
      [5, 11],
      [17, 30],
      [59, 5],
      [60, 3],
      [10, 200],
    ] as const)
      expect(sortedPage(findings, offset, limit)).toEqual(sorted.slice(offset, offset + limit));
    expect(sortedPage([], 0, 5)).toEqual([]);
  });

  it('sorts by severity, route, rule id and natural id; counts and status follow', () => {
    const doc = addEquipment(addMember(profileDocument({ origin: { offsetM: [512000, 0, 0] } })), 'P*101');
    const findings = runRules(ALL_S3D_RULES, ruleViewOf(doc, ['reference', 'steel', 'equipment']));
    expect(findings.map((item) => item.severity)).toEqual(
      [...findings.map((item) => item.severity)].sort(
        (a, b) => ['error', 'warning', 'info'].indexOf(a) - ['error', 'warning', 'info'].indexOf(b),
      ),
    );
    expect(statusOf(findings)).toBe('fail');
    expect(countFindings(findings).error).toBeGreaterThan(0);
    expect(statusOf([finding({ severity: 'warning' })])).toBe('warn');
    expect(statusOf([])).toBe('pass');
    const layered = runRules(ALL_S3D_RULES, ruleViewOf(doc, ['equipment']), { layers: ['L2'] });
    expect(layered.every((item) => item.layer === 'L2' || item.layer === 'meta')).toBe(true);
  });

  it('effectiveSeverity raises freely, lowers only overridable rules', () => {
    const rule = (id: string): (typeof ALL_S3D_RULES)[number] =>
      ALL_S3D_RULES.find((candidate) => candidate.id === id) as (typeof ALL_S3D_RULES)[number];
    expect(effectiveSeverity(rule('S3D-GEN-03'), { 'S3D-GEN-03': 'info' })).toBe('info');
    expect(effectiveSeverity(rule('S3D-GEN-03'), { 'S3D-GEN-03': 'error' })).toBe('error');
    expect(effectiveSeverity(rule('S3D-GEN-01'), { 'S3D-GEN-01': 'info' })).toBe('error');
    expect(effectiveSeverity(rule('S3D-GEN-12'), { 'S3D-GEN-12': 'warning' })).toBe('error');
    expect(effectiveSeverity(rule('S3D-GEN-03'), {})).toBe('warning');
  });

  it('a grade C finding says so in its message', () => {
    const doc = addEquipment(profileDocument({ units: { length: 'm' } }), 'P-101');
    const [suspect] = runRules(ALL_S3D_RULES, ruleViewOf(doc, ['equipment'])).filter((item) => item.ruleId === 'S3D-GEN-04');
    expect(suspect?.message).toContain('grade C evidence');
  });

  it('exportGate: errors block, force needs a reason, unforceable errors always block', () => {
    const errors = [finding({ ruleId: 'S3D-STL-02' }), finding({ ruleId: 'S3D-STL-01' }), finding({ ruleId: 'S3D-STL-01' })];
    expect(exportGate([], undefined, undefined)).toEqual({ ok: true, forced: false, forcedRules: [] });
    const blocked = exportGate(errors, undefined, undefined);
    expect(blocked).toMatchObject({ ok: false, code: 'S3D_EXPORT_BLOCKED', ruleIds: ['S3D-STL-01', 'S3D-STL-02'] });
    expect(exportGate(errors, true, ' ')).toMatchObject({ ok: false, code: 'S3D_FORCE_REASON_MISSING' });
    expect(exportGate(errors, true, 'reviewed')).toEqual({
      ok: true,
      forced: true,
      forcedRules: [
        { ruleId: 'S3D-STL-01', count: 2 },
        { ruleId: 'S3D-STL-02', count: 1 },
      ],
    });
    expect(exportGate([finding({ severity: 'warning' })], undefined, undefined)).toMatchObject({ ok: true, forced: false });
    const unforceable = [finding({ ruleId: 'S3D-GEN-12', unforceable: true, layer: 'L4' })];
    expect(exportGate(unforceable, true, 'reason')).toMatchObject({ ok: false, code: 'S3D_SELFCHECK_FAILED' });
  });

  it('selfCheckGate refuses L0 / L4 errors only', () => {
    expect(selfCheckGate([finding({ layer: 'L3' }), finding({ layer: 'L4', severity: 'warning' })])).toBeNull();
    expect(selfCheckGate([finding({ layer: 'L0', ruleId: 'S3D-REF-02' })])).toMatchObject({
      ok: false,
      code: 'S3D_SELFCHECK_FAILED',
      ruleIds: ['S3D-REF-02'],
    });
  });

  it('the installed checker port runs the same rules as the engine', () => {
    const view = ruleViewOf(createEmptyDocument(), ['equipment']);
    expect(runS3dChecks(view).map((item) => item.ruleId)).toEqual(runRules(ALL_S3D_RULES, view).map((item) => item.ruleId));
    expect(runS3dChecks(view, ['L1']).map((item) => item.ruleId)).toContain('S3D-GEN-01');
  });
});
