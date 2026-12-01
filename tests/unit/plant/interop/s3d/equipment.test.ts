/** Plant 11 S3D M5: equipment, nozzle and hierarchy sheets, codelists, per-tag STEP files and the S3D-EQP rules (SC-S3D-04 / 05; VC-S3D-13, 14; FR-S3D-14 ... 18). */

import { describe, expect, it } from 'vitest';
import { readCsv } from '@lib/csvRead';
import { base64ToUint8Array } from '@lib/base64';
import { readXlsx } from '@lib/xlsxRead';
import { sha256Hex } from '@lib/sha256';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import type { Entity } from '@core/model/types';
import { codelistDefault, codelistValue, npdListed } from '@aec/plant/interop/s3d/equipment/codelists';
import { equipmentViews } from '@aec/plant/interop/s3d/equipment/equipmentView';
import {
  directionProblem,
  plantDirection,
  plantPoint,
  plantRotationDeg,
  roundTo,
  secondaryVector,
} from '@aec/plant/interop/s3d/equipment/frame';
import { geometryFileName } from '@aec/plant/interop/s3d/equipment/fileNames';
import { defaultedFields, nozzleCodelists } from '@aec/plant/interop/s3d/equipment/sheets';
import { GEOMETRY_INTENT_NAME, EQP_RULES } from '@aec/plant/interop/s3d/rules/eqp';
import { runRules } from '@aec/plant/interop/s3d/rules/engine';
import type { S3dRuleView, WrittenFile } from '@aec/plant/interop/s3d/rules/types';
import { ruleViewOf } from '@aec/plant/interop/s3d/views/objects';
import { getS3d } from '@aec/plant/interop/s3d/model';
import { apply, data as queryData } from '../../../../helpers/commandAssertions';
import { equipmentDocument, fileOf, kernelContext, negativeDocument, noKernelContext, packageOf, withProfile } from './equipmentFixtures';
import { withTable } from './s3dFixtures';

const rows = (content: string | undefined): string[][] => {
  const read = readCsv(content ?? '');
  if (!read.ok) throw new Error(read.message);
  return read.rows.slice(1);
};

const findings = (
  doc: ReturnType<typeof equipmentDocument>,
  code: string,
  routes: string[] = ['equipment'],
): Array<{ ids: string[]; paths: string[]; severity: string; message: string }> =>
  queryData<{ findings: Array<{ code: string; ids: string[]; paths: string[]; severity: string; message: string }> }>(
    doc,
    'check_s3d_export',
    { routes, limit: 5000 },
  ).findings.filter((finding) => finding.code === code);

describe('equipment views and frame', () => {
  it('lists the tags in natural order with nozzles by mark and plant coordinates in metres', () => {
    const doc = equipmentDocument();
    const s3d = getS3d(doc);
    expect(s3d).not.toBeNull();
    const views = equipmentViews(doc, s3d!);
    expect(views.map((view) => view.tag)).toEqual(['P-101', 'V-101']);
    expect(views.map((view) => view.nozzles.map((nozzle) => nozzle.portId))).toEqual([['P-101:N1', 'P-101:N2'], ['V-101:N1']]);
    const vessel = views[1]!;
    expect(vessel.className).toBe('PressureVessel');
    expect(vessel.positionM).toEqual([7, 3, 0]);
    const inlet = vessel.nozzles[0]!;
    expect(inlet).toMatchObject({ npd: '4', npdValue: 4, flow: 'in', flowDerived: true, rating: 'CL150', facing: 'RF' });
    expect(inlet.direction).toEqual([-1, 0, 0]);
    expect(inlet.secondary).toEqual([0, 0, 1]);
  });

  it('derives the flow direction from the runs that start or end at the nozzle', () => {
    const doc = equipmentDocument();
    const [pump] = equipmentViews(doc, getS3d(doc)!);
    expect(pump?.nozzles.map((nozzle) => [nozzle.mark, nozzle.flow, nozzle.flowDerived])).toEqual([
      ['N1', 'both', false],
      ['N2', 'out', true],
    ]);
    expect(pump?.nozzles[1]?.pipingSpec).toBe('');
    const mapped = withTable(doc, 'spec', [{ llullSpec: 'CS150', s3dSpec: '1C0031' }]);
    expect(equipmentViews(mapped, getS3d(mapped)!)[0]?.nozzles[1]?.pipingSpec).toBe('1C0031');
  });

  it('moves positions and directions with the profile origin: rotation about +Z, then the offset (mode none = identity)', () => {
    const origin = { offsetM: [10, 20, 5] as [number, number, number], rotationDeg: 90, mode: 'site_placement' as const };
    expect(plantPoint(origin, [1, 0, 2]).map((value) => roundTo(value, 9))).toEqual([10, 21, 7]);
    expect(plantDirection(origin, [1, 0, 0]).map((value) => roundTo(value, 9))).toEqual([0, 1, 0]);
    expect(plantPoint({ ...origin, mode: 'none' }, [1, 0, 2])).toEqual([1, 0, 2]);
    expect(plantDirection({ ...origin, mode: 'none' }, [1, 0, 0])).toEqual([1, 0, 0]);
    expect(plantRotationDeg(origin, Math.PI / 2)).toBe(180);
    expect(plantRotationDeg({ ...origin, mode: 'none' }, -Math.PI / 2)).toBe(270);
    const doc = withProfile(equipmentDocument(), { origin: { offsetM: [100, 200, 3], rotationDeg: 90 } });
    const vessel = equipmentViews(doc, getS3d(doc)!)[1]!;
    expect(vessel.positionM.map((value) => roundTo(value, 6))).toEqual([97, 207, 3]);
    expect(vessel.rotationDeg).toBe(90);
    expect(vessel.nozzles[0]?.direction.map((value) => roundTo(value, 9))).toEqual([0, -1, 0]);
  });

  it('the secondary vector is the frame +Z perpendicular to the direction, the frame +X for a vertical nozzle, zero without a direction', () => {
    expect(secondaryVector([1, 0, 0], [1, 0, 0])).toEqual([0, 0, 1]);
    expect(secondaryVector([0, 0, 1], [0, 1, 0])).toEqual([0, 1, 0]);
    expect(secondaryVector([0, 0, 0], [0, 0, 0])).toEqual([0, 0, 1]);
    expect(secondaryVector([0, 0, 1], [0, 0, 1])).toEqual([0, 0, 0]);
    expect(directionProblem([0, 0, 1], [1, 0, 0])).toBeNull();
    expect(directionProblem([0, 0, 2], [1, 0, 0])).toContain('not a unit vector');
    expect(directionProblem([0, 0, 1], [0, 0, 1])).toContain('not a perpendicular unit vector');
  });
});

describe('codelists', () => {
  const doc = equipmentDocument();
  const s3d = getS3d(doc)!;

  it('resolves a llull value through an exact row, then a * row; a missing row is not found', () => {
    expect(codelistValue(s3d, 'EndPreparation', 'RF')).toEqual({ value: 'RFFE', found: true, defaulted: false });
    expect(codelistValue(s3d, 'EndPractice', 'anything')).toMatchObject({ value: 'US Practice', found: true });
    expect(codelistValue(s3d, 'EndPreparation', 'RTJ')).toEqual({ value: '', found: false, defaulted: false });
    expect(codelistValue(null, 'EndPreparation', 'RF').found).toBe(false);
  });

  it('takes the isDefault row of a codelist and flags it defaulted; none gives an empty value', () => {
    expect(codelistDefault(s3d, 'ScheduleThickness')).toEqual({ value: 'STD', found: true, defaulted: true });
    expect(codelistDefault(s3d, 'FlowDirection').found).toBe(false);
    const noDefault = withTable(doc, 'codelist', [{ codelist: 'EndPractice', llullValue: '*', s3dValue: 'X', isDefault: 'true' }]);
    expect(codelistDefault(getS3d(noDefault)!, 'EndPractice').defaulted).toBe(true);
    const view = equipmentViews(doc, s3d)[0]!.nozzles[0]!;
    expect(defaultedFields(nozzleCodelists(s3d, view))).toEqual(['EndPractice', 'ScheduleThickness', 'EndStandard']);
    expect(defaultedFields(nozzleCodelists({ ...s3d, tables: {} }, view))).toEqual([]);
  });

  it('lists a nominal size when a size row of the NPD system has it (any spec or *), by number or fraction key', () => {
    expect(npdListed(s3d, 'in', 4, '4')).toBe(true);
    expect(npdListed(s3d, 'in', 2, '2')).toBe(false);
    expect(npdListed(s3d, 'mm', 4, '4')).toBe(false);
    const fraction = withTable(doc, 'size', [{ s3dSpec: '*', npdSystem: 'in', npd: 1.5 }]);
    expect(npdListed(getS3d(fraction)!, 'in', 1.5, '1-1/2')).toBe(true);
    expect(npdListed(null, 'in', 4, '4')).toBe(false);
  });
});

describe('sheets (VC-S3D-13)', () => {
  const { data } = packageOf(equipmentDocument());

  it('writes 2 equipment rows, 3 nozzle rows (NPD 4; both / out / in) and 1 hierarchy row, keyed on the tag', () => {
    const equipment = fileOf(data, 'equipment/equipment.csv');
    expect(equipment.rows).toBe(2);
    expect(rows(equipment.content).map((row) => row.slice(0, 6))).toEqual([
      ['P-101', 'CentrifugalPump', '', '', 'imported_shape', 'Demo plant\\Area 1\\U10'],
      ['V-101', 'PressureVessel', '', '', 'designed', 'Demo plant\\Area 1\\U10'],
    ]);
    const nozzles = rows(fileOf(data, 'equipment/nozzles.csv').content);
    expect(nozzles.map((row) => [row[2], row[12], row[13], row[19]])).toEqual([
      ['P-101:N1', '4', 'in', 'Flow may enter or leave'],
      ['P-101:N2', '4', 'in', 'Flow leaves this port'],
      ['V-101:N1', '4', 'in', 'Flow enters'],
    ]);
    expect(nozzles.map((row) => row.slice(14, 19))).toEqual(Array(3).fill(['RFFE', 'CL150', 'US Practice', 'STD', 'ASME B16.5']));
    expect(nozzles.map((row) => row[21])).toEqual(Array(3).fill('EndPractice;ScheduleThickness;EndStandard'));
    expect(rows(fileOf(data, 'equipment/hierarchy.csv').content)).toEqual([['U10', 'unit', 'Demo plant\\Area 1\\U10', '']]);
  });

  it('positions every nozzle in plant metres with an outward unit direction and a perpendicular secondary vector', () => {
    const nozzles = rows(fileOf(data, 'equipment/nozzles.csv').content).map((row) => row.slice(3, 12).map(Number));
    expect(nozzles[2]).toEqual([6, 3, 4, -1, 0, 0, 0, 0, 1]);
    for (const row of nozzles) {
      const [dx = 0, dy = 0, dz = 0, sx = 0, sy = 0, sz = 0] = row.slice(3);
      expect(Math.hypot(dx, dy, dz)).toBeCloseTo(1, 6);
      expect(dx * sx + dy * sy + dz * sz).toBeCloseTo(0, 6);
    }
  });

  it('flags unverified tables per equipment and takes the weight from the model (3 decimals)', () => {
    const [pump, vessel] = rows(fileOf(data, 'equipment/equipment.csv').content);
    expect(pump?.[14]).toBe('true');
    expect(pump?.[12]).toBe('650');
    expect(vessel?.[12]).toBe('2432.636');
    const verified = apply(
      apply(equipmentDocument(), 'import_s3d_mapping', {
        table: 'equipment_class',
        format: 'json',
        mode: 'apply',
        unverified: false,
        rows: [
          { llullClass: 'CentrifugalPump', mode: 'imported_shape' },
          { llullClass: 'PressureVessel', mode: 'designed' },
        ],
      }),
      'import_s3d_mapping',
      {
        table: 'hierarchy',
        format: 'json',
        mode: 'apply',
        unverified: false,
        rows: [{ llullNode: 'U10', s3dSystemPath: 'Demo plant\\Area 1\\U10' }],
      },
    );
    expect(rows(fileOf(packageOf(verified).data, 'equipment/equipment.csv').content).map((row) => row[14])).toEqual(['false', 'false']);
  });

  it('writes an XLSX workbook per sheet with the profile sheetFormat xlsx (base64, hash of the bytes)', () => {
    const xlsx = packageOf(withProfile(equipmentDocument(), { equipment: { sheetFormat: 'xlsx' } })).data;
    const nozzles = fileOf(xlsx, 'equipment/nozzles.xlsx');
    expect(nozzles.content).toBeUndefined();
    const bytes = base64ToUint8Array(nozzles.base64 ?? '');
    expect(sha256Hex(bytes!)).toBe(nozzles.sha256);
    const read = readXlsx(bytes!);
    expect(read.ok && read.sheets[0]?.rows.length).toBe(4);
    expect(nozzles.rows).toBe(3);
    expect(nozzles.selfCheck).toEqual({ parseError: null, mismatches: [], stable: true });
    expect(xlsx.files.map((file) => file.name)).not.toContain('equipment/nozzles.csv');
  });

  it('is byte-identical for the same document', () => {
    const again = packageOf(equipmentDocument()).data;
    expect(again.files.map((file) => file.sha256)).toEqual(data.files.map((file) => file.sha256));
  });
});

describe('geometry files (kernel-optional)', () => {
  it('writes one STEP file per tag at the equipment local datum when a kernel is present, and names it in the sheet', () => {
    const solids: Entity[] = [];
    const { ctx } = kernelContext({ onSolid: (entity) => solids.push(entity) });
    const { data } = packageOf(equipmentDocument(), {}, ctx);
    expect(data.files.filter((file) => file.name.startsWith('equipment/geometry/')).map((file) => file.name)).toEqual([
      'equipment/geometry/P-101.stp',
      'equipment/geometry/V-101.stp',
    ]);
    expect(data.geometry).toEqual({ written: ['equipment/geometry/P-101.stp', 'equipment/geometry/V-101.stp'], skipped: [] });
    expect(rows(fileOf(data, 'equipment/equipment.csv').content).map((row) => row[13])).toEqual([
      'geometry/P-101.stp',
      'geometry/V-101.stp',
    ]);
    const vesselBodies = solids.filter((entity) => entity.id === 'equipment-2:body' || entity.id === 'equipment-2:skirt');
    expect(vesselBodies.length).toBeGreaterThan(0);
    for (const entity of vesselBodies) expect(entity.position.slice(0, 2)).toEqual([0, 0]);
    expect(data.report.findings.map((finding) => finding.code)).not.toContain('S3D_EQP_NO_KERNEL');
    for (const file of data.files.filter((entry) => entry.format === 'step')) expect(file.selfCheck?.parseError).toBeNull();
  });

  it('skips the files with the warning S3D_EQP_NO_KERNEL without a kernel; the sheets are complete', () => {
    const { data } = packageOf(equipmentDocument(), {}, noKernelContext());
    expect(data.files.some((file) => file.name.endsWith('.stp') && file.name.startsWith('equipment/geometry/'))).toBe(false);
    expect(data.geometry.skipped.map((skip) => skip.tag)).toEqual(['P-101', 'V-101']);
    const warning = data.report.findings.find((finding) => finding.code === 'S3D_EQP_NO_KERNEL');
    expect(warning).toMatchObject({ severity: 'warning', ids: ['P-101', 'V-101'] });
    expect(rows(fileOf(data, 'equipment/equipment.csv').content).map((row) => row[13])).toEqual(['', '']);
    expect(rows(fileOf(data, 'equipment/nozzles.csv').content)).toHaveLength(3);
  });

  it('skips the tags a kernel without a STEP writer refuses, with the reason', () => {
    const { ctx } = kernelContext({ noWriter: true });
    const { data } = packageOf(equipmentDocument(), {}, ctx);
    expect(data.geometry.written).toEqual([]);
    expect(data.geometry.skipped.map((skip) => skip.reason)).toEqual(['XCH_WRITER_UNAVAILABLE', 'XCH_WRITER_UNAVAILABLE']);
    expect(data.report.findings.map((finding) => finding.code)).toContain('S3D_EQP_NO_KERNEL');
  });

  it('writes no geometry file and no warning with profile equipment.geometry none', () => {
    const { ctx } = kernelContext();
    const { data } = packageOf(withProfile(equipmentDocument(), { equipment: { geometry: 'none' } }), {}, ctx);
    expect(data.files.some((file) => file.name.startsWith('equipment/geometry/'))).toBe(false);
    expect(data.geometry).toEqual({ written: [], skipped: [] });
  });

  it('names a file after the sanitised tag: forbidden characters, separators and blanks become _', () => {
    expect(geometryFileName('P-101', '\\/:*?"<>|')).toBe('P-101.stp');
    expect(geometryFileName('A/1:B', '\\/:*?"<>|')).toBe('A_1_B.stp');
    expect(geometryFileName('  ', '')).toBe('_.stp');
    expect(geometryFileName('x\u0001y', '')).toBe('x_y.stp');
  });
});

describe('equipment the package cannot describe', () => {
  it('an equipment whose level is gone has no ports and no geometry: the tag is skipped with the reason', () => {
    const doc = equipmentDocument();
    const orphan = { ...doc, building: { ...doc.building!, levels: {} } };
    const { ctx } = kernelContext();
    const { data } = packageOf(withProfile(orphan, {}), {}, ctx);
    expect(data.geometry.skipped).toEqual([
      { tag: 'P-101', reason: 'the equipment has no solid geometry' },
      { tag: 'V-101', reason: 'the equipment has no solid geometry' },
    ]);
    expect(rows(fileOf(data, 'equipment/nozzles.csv').content)).toEqual([]);
  });

  it('a nozzle DN with no nominal size in the NPD system is S3D-EQP-03 and is written as its DN', () => {
    const doc = equipmentDocument();
    const elements = Object.fromEntries(
      Object.entries(doc.building!.elements).map(([id, element]) => [
        id,
        element.category === 'equipment' && element.plant !== undefined
          ? { ...element, plant: { ...element.plant, nozzles: element.plant.nozzles.map((nozzle) => ({ ...nozzle, dn: 97 })) } }
          : element,
      ]),
    );
    const odd = { ...doc, building: { ...doc.building!, elements } };
    const [vessel] = equipmentViews(odd, getS3d(odd)!).slice(1);
    expect(vessel?.nozzles[0]).toMatchObject({ npd: '97', npdPaired: false });
    expect(findings(odd, 'S3D_EQP_NPD').map((hit) => hit.ids)).toEqual([['P-101:N1'], ['P-101:N2'], ['V-101:N1']]);
    expect(findings(odd, 'S3D_EQP_NPD')[0]?.message).toContain('DN 97, which has no nominal size in the NPD system "in"');
  });

  it('an equipment under a node without a hierarchy row has an empty system path and no hierarchy sheet row', () => {
    const doc = withTable(equipmentDocument(), 'hierarchy', [{ llullNode: 'U99', s3dSystemPath: 'Elsewhere' }]);
    const { data } = packageOf(doc, { force: true, forceReason: 'review' });
    expect(rows(fileOf(data, 'equipment/equipment.csv').content).map((row) => row[5])).toEqual(['', '']);
    expect(rows(fileOf(data, 'equipment/hierarchy.csv').content)).toEqual([]);
  });
});

describe('S3D-EQP rules on SC-S3D-05 (VC-S3D-14)', () => {
  const doc = negativeDocument();

  it('EQP-04 names the RTJ facing and the CL600 rating of V-101:N3 by path', () => {
    const hits = findings(doc, 'S3D_EQP_CODELIST');
    expect(hits.map((hit) => hit.paths)).toEqual([['nozzles[V-101:N3].endPreparation'], ['nozzles[V-101:N3].pressureRating']]);
    expect(hits.every((hit) => hit.severity === 'error')).toBe(true);
  });

  it('EQP-03 lists the NPS 2 nozzle, which is not in the NPD table', () => {
    expect(findings(doc, 'S3D_EQP_NPD').map((hit) => hit.ids)).toEqual([['V-101:N3']]);
    expect(findings(doc, 'S3D_EQP_NPD')[0]?.message).toContain('NPD 2');
  });

  it('EQP-02 / DAT-01 / EQP-01: equipment without a plant object has no class and no hierarchy node; a blank tag is an error', () => {
    expect(findings(doc, 'S3D_EQP_CLASS_UNMAPPED')).toHaveLength(2);
    expect(findings(doc, 'S3D_EQP_CLASS_UNMAPPED')[0]?.message).toContain('no plant class');
    expect(findings(doc, 'S3D_DAT_HIERARCHY_UNMAPPED')).toHaveLength(2);
    const classified = equipmentDocument();
    const unmapped = apply(classified, 'import_s3d_mapping', {
      table: 'equipment_class',
      format: 'json',
      mode: 'apply',
      rows: [{ llullClass: 'PressureVessel', mode: 'designed' }],
    });
    expect(findings(unmapped, 'S3D_EQP_CLASS_UNMAPPED').map((hit) => hit.message)).toEqual([expect.stringContaining('CentrifugalPump')]);
    const elements = Object.fromEntries(
      Object.entries(doc.building?.elements ?? {}).map(([id, element]) => [
        id,
        id === 'equipment-1' && element.category === 'equipment' ? { ...element, mark: ' ' } : element,
      ]),
    );
    const blank = { ...doc, building: { ...doc.building!, elements } };
    const rule = EQP_RULES.find((candidate) => candidate.id === 'S3D-EQP-01')!;
    expect(rule.check(ruleViewOf(blank, ['equipment'])).map((hit) => hit.ids)).toEqual([['equipment-1']]);
    expect(rule.check(ruleViewOf(equipmentDocument(), ['equipment']))).toEqual([]);
  });

  it('EQP-05 lists the defaulted fields of every nozzle; a codelist without default rows says so', () => {
    const hits = findings(equipmentDocument(), 'S3D_EQP_FIELD_DEFAULTED');
    expect(hits).toHaveLength(3);
    expect(hits[0]?.paths).toEqual([
      'nozzles[P-101:N1].endPractice',
      'nozzles[P-101:N1].scheduleThickness',
      'nozzles[P-101:N1].endStandard',
    ]);
    const bare = withTable(equipmentDocument(), 'codelist', [{ codelist: 'EndPreparation', llullValue: 'RF', s3dValue: 'RFFE' }]);
    expect(findings(bare, 'S3D_EQP_FIELD_DEFAULTED')[0]?.message).toContain('no default row');
  });

  it('EQP-08 warns for the unconnected suction nozzle only; EQP-07 states the outward convention once', () => {
    expect(findings(equipmentDocument(), 'S3D_EQP_FLOW_UNKNOWN').map((hit) => [hit.ids, hit.severity])).toEqual([
      [['P-101:N1'], 'warning'],
    ]);
    expect(findings(equipmentDocument(), 'S3D_EQP_DIR_CONVENTION')).toHaveLength(1);
    const bare = apply(withProfileDoc(createEmptyDocument()), 'add_equipment', {
      name: 'x',
      mark: 'X-1',
      location: [0, 0],
      size: [1000, 1000, 1000],
    });
    expect(findings(bare, 'S3D_EQP_DIR_CONVENTION')).toEqual([]);
  });

  it('EQP-09 refuses two tags that sanitise to the same geometry file name', () => {
    let clash = withProfileDoc(createEmptyDocument());
    clash = apply(clash, 'add_equipment', { name: 'a', mark: 'A/1', location: [0, 0], size: [1000, 1000, 1000] });
    clash = apply(clash, 'add_equipment', { name: 'b', mark: 'A:1', location: [3000, 0], size: [1000, 1000, 1000] });
    const hits = findings(clash, 'S3D_EQP_FILE_NAME');
    expect(hits).toHaveLength(1);
    expect(hits[0]?.message).toContain('A_1.stp');
  });
});

function withProfileDoc(doc: ReturnType<typeof createEmptyDocument>): ReturnType<typeof createEmptyDocument> {
  return apply(apply(doc, 'set_units', { units: 'mm' }), 'set_s3d_profile', { profile: {} });
}

describe('S3D-EQP rules on written files (L0 / L4 / meta)', () => {
  const doc = equipmentDocument();
  const view = (written: WrittenFile[], profileDoc = doc): S3dRuleView => ({ ...ruleViewOf(profileDoc, ['equipment']), written });
  const file = (name: string, content: string, format: WrittenFile['format'], meta?: unknown): WrittenFile => ({
    name,
    route: 'equipment',
    format,
    content,
    selfCheck: { parseError: null, mismatches: [], stable: true },
    ...(meta === undefined ? {} : { meta }),
  });
  const ids = (written: WrittenFile[], layers?: Array<'L0' | 'L1' | 'L4' | 'meta'>, profileDoc = doc): string[] =>
    runRules(EQP_RULES, view(written, profileDoc), layers === undefined ? {} : { layers }).map((finding) => finding.ruleId);

  it('EQP-10: a geometry file whose bodies are not all exact solids is an L4 error', () => {
    const closed = file('equipment/geometry/P-101.stp', '', 'step', { solidCount: 2, expected: 2, skippedEntities: [], faceted: [] });
    expect(ids([closed], ['L4'])).toEqual([]);
    const open = file('equipment/geometry/V-101.stp', '', 'step', {
      solidCount: 1,
      expected: 2,
      skippedEntities: ['equipment-2:skirt'],
      faceted: ['equipment-2:body'],
    });
    const found = runRules(EQP_RULES, view([open]), { layers: ['L4'] });
    expect(found.map((finding) => [finding.ruleId, finding.severity])).toEqual([['S3D-EQP-10', 'error']]);
    expect(found[0]?.message).toContain('not written: equipment-2:skirt');
    expect(found[0]?.message).toContain('faceted: equipment-2:body');
  });

  it('EQP-11: the geometry intent lists the skipped tags; none skipped is silent', () => {
    const intent = (skipped: unknown): WrittenFile => file(GEOMETRY_INTENT_NAME, '', 'text', { skipped });
    expect(ids([intent([])], ['L1'])).toEqual([]);
    expect(ids([intent([{ tag: 'P-101', reason: 'no geometry kernel' }])], ['L1'])).toEqual(['S3D-EQP-11']);
    expect(ids([file(GEOMETRY_INTENT_NAME, '', 'text')], ['L1'])).toEqual([]);
  });

  it('EQP-13: Delete-and-Replace in the profile or in a catalog file is an L0 error; Append is clean', () => {
    const s3d = getS3d(doc)!;
    const replace = (mode: string): S3dRuleView => ({
      ...view([]),
      s3d: {
        ...s3d,
        profile: { ...s3d.profile, equipment: { ...s3d.profile.equipment, catalogMode: 'catalog_pack', bulkloadMode: mode as 'append' } },
      },
    });
    const rule = EQP_RULES.find((candidate) => candidate.id === 'S3D-EQP-13')!;
    expect(rule.check(replace('append'))).toEqual([]);
    expect(rule.check(replace('delete_replace')).map((hit) => hit.paths)).toEqual([['profile.equipment.bulkloadMode']]);
    expect(ids([file('catalog/LOAD_ORDER.txt', 'mode: Delete and Replace', 'text')], ['L0'])).toEqual(['S3D-EQP-13']);
    expect(ids([file('catalog/LOAD_ORDER.txt', 'mode: Append', 'text')], ['L0'])).toEqual([]);
  });

  it('EQP-14: codelists load first, rows sit between Start and End, part numbers are unique', () => {
    const order = (text: string): string[] => ids([file('catalog/LOAD_ORDER.txt', text, 'text')], ['L0']);
    expect(order('1 codelists.xlsx\n2 part_pumps.xlsx\nmode Append')).toEqual([]);
    expect(order('1 part_pumps.xlsx\n2 codelists.xlsx\nmode Append')).toEqual(['S3D-EQP-14']);
    const sheet = (text: string): string[] => ids([file('catalog/pumps.csv', text, 'csv')], ['L0']);
    expect(sheet('Head,x\nStart,\n,P1\n,P2\nEnd,\n')).toEqual([]);
    expect(sheet('Head,x\n,P1\n')).toEqual(['S3D-EQP-14']);
    expect(sheet('Head,x\nEnd,\nStart,\n')).toEqual(['S3D-EQP-14']);
    expect(sheet('Head,x\nStart,\n,P1\n,P1\nEnd,\n')).toEqual(['S3D-EQP-14']);
    expect(sheet('"unterminated')).toEqual(['S3D-EQP-14']);
  });

  it('EQP-12: Place Imported Shape classes draw the SAT note; designed classes do not', () => {
    const found = (target: typeof doc): string[] =>
      queryData<{ findings: Array<{ code: string }> }>(target, 'check_s3d_export', { routes: ['equipment'], layers: ['L1'] }).findings.map(
        (finding) => finding.code,
      );
    expect(found(doc)).toContain('S3D_EQP_NO_SAT');
    const designed = withTable(doc, 'equipment_class', [
      { llullClass: 'CentrifugalPump', mode: 'designed' },
      { llullClass: 'PressureVessel', mode: 'designed' },
    ]);
    expect(found(designed)).not.toContain('S3D_EQP_NO_SAT');
  });

  it('is pure: a check never changes the document', () => {
    const before = JSON.stringify(doc);
    execute(doc, 'check_s3d_export', { routes: ['equipment'] });
    expect(JSON.stringify(doc)).toBe(before);
  });
});
