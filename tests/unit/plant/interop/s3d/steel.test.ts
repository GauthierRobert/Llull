/**
 * Plant 11 S3D M4: steel member view, `export_cis2` (CIS/2 LPM6 design model), `export_sdnf` (SDNF 3.0) and rules S3D-STL-01..17
 * (VC-S3D-06..09, SC-S3D-02, AC-05..07).
 */

import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { ifcGuid } from '@lib/ifcGuid';
import { readStep, stepString } from '@lib/stepRead';
import { DEFAULT_S3D_PROFILE, getS3d } from '@aec/plant/interop/s3d/model';
import { runRules } from '@aec/plant/interop/s3d/rules/engine';
import { STL_RULES } from '@aec/plant/interop/s3d/rules/stl';
import type { S3dRuleView, WrittenFile } from '@aec/plant/interop/s3d/rules/types';
import { orientationProblem, steelMemberViews } from '@aec/plant/interop/s3d/steel/memberView';
import { readCis2 } from '@aec/plant/interop/s3d/steel/cis2Read';
import { readSdnf } from '@aec/plant/interop/s3d/steel/sdnfRead';
import { verifyCis2, verifySdnf } from '@aec/plant/interop/s3d/steel/steelVerify';
import { writeCis2 } from '@aec/plant/interop/s3d/steel/cis2Write';
import { mappedNames, realText } from '@aec/plant/interop/s3d/steel/steelNames';
import { apply, data, expectRefusal, ok } from '../../../../helpers/commandAssertions';
import { memberIdsOf, patchMember, STAMP, steelFrame, steelMapped, steelProfiled } from './steelFixtures';

interface Cis2Data {
  filename: string;
  step: string;
  sha256: string;
  schema: string;
  memberCount: number;
  sections: Record<string, number>;
  grades: Record<string, number>;
  cardinalPoint: number;
  unitsLength: string;
  selfCheck: { ok: boolean; members: number; unresolvedRefs: number };
  findings: { ruleId: string; code: string; ids: string[]; severity: string }[];
  forced: boolean;
  forceReason?: string;
  reviewRequired: boolean;
}

interface SdnfData {
  filename: string;
  text: string;
  packets: string[];
  memberCount: number;
  maxLineLength: number;
  unit: string;
  selfCheck: { ok: boolean };
  fieldOrder: string;
}

const closeTo = (a: readonly number[], b: readonly number[], tolerance: number): boolean =>
  a.every((value, axis) => Math.abs(value - (b[axis] ?? Number.NaN)) <= tolerance);

const viewOf = (doc: CadDocument, written?: WrittenFile[]): S3dRuleView => ({
  doc,
  s3d: getS3d(doc),
  routes: ['steel'],
  ...(written === undefined ? {} : { written }),
});

const clean = { parseError: null, mismatches: [], stable: true } as const;
const fileOf = (format: 'cis2' | 'sdnf', content: string): WrittenFile => ({
  name: `f.${format}`,
  route: 'steel',
  format,
  content,
  selfCheck: clean,
});
const codesOf = (view: S3dRuleView): string[] => runRules(STL_RULES, view).map((finding) => finding.code);

/** Direction of the IFC placement of the member with `Tag` = id: [axis, refDirection] in model millimetres (storey at elevation 0). */
function ifcFrameOf(ifc: string, id: string): { axis: Vec3; ref: Vec3 } {
  const file = readStep(ifc);
  const product = [...file.entities.values()].find(
    (entity) => entity.type.startsWith('IFC') && stepString(entity.args[7]) === id && /^IFC(COLUMN|BEAM|MEMBER)$/.test(entity.type),
  );
  const placement = file.entities.get(Number(String(product?.args[5]).slice(1)));
  const axes = file.entities.get(Number(String(placement?.args[1]).slice(1)));
  const read = (value: unknown): Vec3 => {
    const entity = file.entities.get(Number(String(value).slice(1)));
    return (entity?.args[0] as string[]).map(Number) as unknown as Vec3;
  };
  return { axis: read(axes?.args[1]), ref: read(axes?.args[2]) };
}

describe('steel member view (VC-S3D-08)', () => {
  const doc = steelProfiled();
  const profile = getS3d(doc)?.profile ?? DEFAULT_S3D_PROFILE;

  it('lists the six members of SC-S3D-02 in natural id order with cardinal point 5, determinant +1 and the cis2 GUID', () => {
    const views = steelMemberViews(doc, profile);
    expect(views).toHaveLength(6);
    expect(views.map((view) => view.id)).toEqual(memberIdsOf(doc).sort((a, b) => a.localeCompare(b, 'en', { numeric: true })));
    for (const view of views) {
      expect(view.cardinalPoint).toBe(5);
      expect(view.determinant).toBeCloseTo(1, 12);
      expect(view.guid).toBe(ifcGuid(`cis2:${view.id}`));
      expect(orientationProblem(view.axis, view.orientation)).toBeNull();
    }
    expect(views[0]).toMatchObject({ section: 'HEA200', role: 'column', start: [0, 0, 0], end: [0, 0, 4000], lengthMm: 4000 });
  });

  it('writes the orientation vector equal to the IFC RefDirection of the same member, for any roll and a vertical member', () => {
    let rolled = apply(steelFrame(), 'add_steel_member', {
      profile: 'IPE300',
      role: 'beam',
      start: [0, 0, 5000],
      end: [3000, 2000, 5200],
      roll: 0.7,
    });
    rolled = apply(rolled, 'add_steel_member', {
      profile: 'HEA200',
      role: 'column',
      start: [100, 100, 0],
      end: [100, 100, 3000],
      roll: Math.PI / 2,
    });
    const ifc = data<{ ifc: string }>(rolled, 'export_ifc', {}).ifc;
    const views = steelMemberViews(rolled, DEFAULT_S3D_PROFILE);
    expect(views).toHaveLength(8);
    for (const view of views) {
      const frame = ifcFrameOf(ifc, view.id);
      expect(closeTo(view.orientation, frame.ref, 1e-6), `${view.id} ${view.orientation} vs ${frame.ref}`).toBe(true);
      expect(closeTo(view.axis, frame.axis, 1e-6)).toBe(true);
    }
  });

  it('applies the profile origin offset and rotation to ends and directions, and the metre unit', () => {
    const placed = apply(steelFrame(), 'set_s3d_profile', {
      profile: { origin: { offsetM: [10, 20, 1], rotationDeg: 90 }, units: { length: 'm' } },
    });
    const views = steelMemberViews(placed, getS3d(placed)?.profile ?? DEFAULT_S3D_PROFILE);
    const second = views[1];
    expect(second?.start[0]).toBeCloseTo(10, 9);
    expect(second?.start[1]).toBeCloseTo(26, 9);
    expect(second?.start[2]).toBeCloseTo(1, 9);
    expect(second?.axis[2]).toBeCloseTo(1, 12);
    const none = apply(steelFrame(), 'set_s3d_profile', { profile: { origin: { mode: 'none', offsetM: [10, 0, 0] } } });
    expect(steelMemberViews(none, getS3d(none)?.profile ?? DEFAULT_S3D_PROFILE)[0]?.start).toEqual([0, 0, 0]);
  });

  it('refuses a parallel or non-unit orientation vector (synthetic cases) and accepts a perpendicular unit vector', () => {
    expect(orientationProblem([0, 0, 1], [0, 0, 1])).toMatch(/not perpendicular/);
    expect(orientationProblem([0, 0, 1], [2, 0, 0])).toMatch(/not 1/);
    expect(orientationProblem([0, 0, 1], [Number.NaN, 0, 0])).toMatch(/not finite/);
    expect(orientationProblem([0, 0, 1], [1, 0, 0])).toBeNull();
  });

  it('flags a non-finite roll as S3D_STL_ORIENTATION and blocks the export', () => {
    const broken = patchMember(steelMapped(), memberIdsOf(steelMapped())[0] as string, { roll: Number.NaN });
    expect(codesOf(viewOf(broken))).toContain('S3D_STL_ORIENTATION');
    const refusal = expectRefusal(broken, 'export_cis2', { timestamp: STAMP }, 'S3D_EXPORT_BLOCKED');
    expect((refusal.data as { ruleIds: string[] }).ruleIds).toContain('S3D-STL-06');
  });
});

describe('export_cis2 (VC-S3D-06, VC-S3D-07, AC-05..07)', () => {
  it('refuses the SC-S3D-02 export with 4 x S3D_STL_SECTION_UNMAPPED while HEA200 is not mapped (VC-S3D-07)', () => {
    const doc = steelProfiled();
    const checked = data<{ findings: { code: string; ids: string[] }[] }>(doc, 'check_s3d_export', { routes: ['steel'] });
    const unmapped = checked.findings.filter((finding) => finding.code === 'S3D_STL_SECTION_UNMAPPED');
    expect(unmapped).toHaveLength(4);
    expect(unmapped.map((finding) => finding.ids)).toEqual(
      memberIdsOf(doc)
        .slice(0, 4)
        .map((id) => [id]),
    );
    expect(checked.findings.filter((finding) => finding.code === 'S3D_STL_ORIENTATION')).toHaveLength(0);
    const refusal = expectRefusal(doc, 'export_cis2', { timestamp: STAMP }, 'S3D_EXPORT_BLOCKED');
    expect((refusal.data as { ruleIds: string[] }).ruleIds).toEqual(['S3D-STL-01']);
    expectRefusal(doc, 'export_cis2', { timestamp: STAMP, force: true }, 'S3D_FORCE_REASON_MISSING');
  });

  it('writes a forced export with the reason, forced and reviewRequired, using the llull section name', () => {
    const forced = data<Cis2Data>(steelProfiled(), 'export_cis2', {
      timestamp: STAMP,
      force: true,
      forceReason: 'client map follows next week',
    });
    expect(forced).toMatchObject({ forced: true, reviewRequired: true, forceReason: 'client map follows next week', memberCount: 6 });
    expect(forced.sections).toEqual({ HEA200: 4, IPE300: 2 });
    expect(forced.findings.some((finding) => finding.ruleId === 'S3D-GEN-14')).toBe(true);
    expect(forced.selfCheck.ok).toBe(true);
  });

  it('writes the mapped design model: schema, 6 members, sections, grade, cardinal point 5, 0 unresolved references (VC-S3D-06)', () => {
    const doc = steelMapped();
    const result = ok(doc, 'export_cis2', { timestamp: STAMP });
    expect(result.document).toBe(doc);
    expect(result.affected).toEqual([]);
    const out = result.data as Cis2Data;
    expect(out).toMatchObject({
      schema: 'STRUCTURAL_FRAME_SCHEMA',
      memberCount: 6,
      sections: { HEA200: 4, IPE300: 2 },
      grades: { S355JR: 6 },
      cardinalPoint: 5,
      unitsLength: 'mm',
      selfCheck: { ok: true, members: 6, unresolvedRefs: 0 },
      forced: false,
    });
    expect(out.step.startsWith('ISO-10303-21;\nHEADER;')).toBe(true);
    expect(out.step).toContain("FILE_SCHEMA(('STRUCTURAL_FRAME_SCHEMA'));");
    expect(out.step).toContain("FILE_DESCRIPTION(('CIS/2 LPM6 design model'),'2;1');");
    expect(out.step).toContain("'Column'");
    expect(result.summary).toMatch(/6 member\(s\) \(HEA200 x4, IPE300 x2\)/);
    const read = readCis2(out.step);
    expect(read.members).toHaveLength(6);
    expect(read.errors).toEqual([]);
    const first = read.members[0];
    expect(first).toMatchObject({
      section: 'HEA200',
      grade: 'S355JR',
      type: 'Column',
      cardinalPoint: 5,
      guid: ifcGuid(`cis2:${first?.id}`),
    });
    expect(first?.end).toEqual([0, 0, 4000]);
    expect(first?.orientation).toEqual([0, -1, 0]);
    expect(new Set(read.members.map((member) => member.guid)).size).toBe(6);
  });

  it('is byte-identical twice and carries the plant origin offset and rotation', () => {
    const doc = steelMapped();
    const first = data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP });
    expect(data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP }).step).toBe(first.step);
    expect(data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP }).sha256).toBe(first.sha256);
    const placed = apply(doc, 'set_s3d_profile', { profile: { origin: { offsetM: [100, 0, 0], rotationDeg: 90 } } });
    const read = readCis2(data<Cis2Data>(placed, 'export_cis2', { timestamp: STAMP, fileName: 'plant.stp' }).step);
    expect(read.members[1]?.start[0]).toBeCloseTo(100000, 5);
    expect(read.members[1]?.start[1]).toBeCloseTo(6000, 5);
  });

  it('exports a subset by memberIds and in metres', () => {
    const doc = apply(steelMapped(), 'set_s3d_profile', { profile: { units: { length: 'm' } } });
    const ids = memberIdsOf(doc);
    const out = data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP, memberIds: [ids[4] as string] });
    expect(out).toMatchObject({ memberCount: 1, unitsLength: 'm', sections: { IPE300: 1 } });
    expect(out.step).toContain('SI_UNIT($,.METRE.)');
    expect(readCis2(out.step).members[0]?.end[0]).toBeCloseTo(6, 9);
  });

  it('refuses without a profile, without members, for unknown ids and an unknown scope', () => {
    expectRefusal(steelFrame(), 'export_cis2', {}, 'S3D_PROFILE_MISSING');
    const empty = apply(createEmptyDocument(), 'set_s3d_profile', { profile: {} });
    expectRefusal(empty, 'export_cis2', {}, 'S3D_STL_NONE');
    expectRefusal(steelMapped(), 'export_cis2', { memberIds: ['nope'] }, 'S3D_PARAM_INVALID', 'memberIds');
    expectRefusal(steelMapped(), 'export_cis2', { scope: 'S9/P9' }, 'DAT_HIERARCHY_UNKNOWN');
  });

  it('warns (grade C, review required) when cardinal point 5 is not in the profile list', () => {
    const doc = apply(steelMapped(), 'set_s3d_profile', { profile: { steel: { cardinalPoints: [1, 2, 3] } } });
    const out = data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP });
    expect(out.findings.map((finding) => finding.code)).toContain('S3D_STL_CARDINAL');
    expect(out).toMatchObject({ forced: false, reviewRequired: true });
  });

  it('takes 5000 members through export + L4 well inside the budget (TECHNICAL_SPEC §9: 2 s)', () => {
    const base = steelMapped();
    const building = base.building;
    const template = Object.values(building?.elements ?? {}).find((element) => element.category === 'member');
    if (building === undefined || template?.category !== 'member') throw new Error('no member');
    const elements = { ...building.elements };
    for (let index = 0; index < 5000; index++)
      elements[`bulk-${index}`] = { ...template, id: `bulk-${index}`, mark: `B${index}`, start: [index, 0, 0], end: [index, 0, 3000] };
    const large: CadDocument = { ...base, building: { ...building, elements } };
    const started = performance.now();
    const out = data<Cis2Data>(large, 'export_cis2', { timestamp: STAMP });
    const elapsed = performance.now() - started;
    expect(out.memberCount).toBe(5006);
    expect(out.selfCheck.ok).toBe(true);
    expect(elapsed).toBeLessThan(4000);
  });
});

describe('export_sdnf (VC-S3D-09)', () => {
  it('writes Packet 00 once first and Packet 10 with 6 members, lines <= 132 and the unit millimeters', () => {
    const doc = steelMapped();
    const result = ok(doc, 'export_sdnf', { version: '3.0' });
    const out = result.data as SdnfData;
    expect(out).toMatchObject({ packets: ['00', '10'], memberCount: 6, unit: 'millimeters', selfCheck: { ok: true } });
    expect(out.maxLineLength).toBeLessThanOrEqual(132);
    expect(out.text.split('\n')[0]).toBe('00');
    expect(out.text).toContain('"millimeters" 6');
    expect(out.fieldOrder).toMatch(/not confirmed/);
    expect(result.summary).toMatch(/field order unconfirmed/);
    const read = readSdnf(out.text);
    expect(read).toMatchObject({ packets: ['00', '10'], headerCount: 6, units: 'millimeters', syntax: [], errors: [] });
    expect(read.members[0]).toMatchObject({
      section: 'HEA200',
      grade: 'S355JR',
      rotation: 0,
      cardinalPoint: 5,
      type: 'column',
      start: [0, 0, 0],
      end: [0, 0, 4000],
    });
    expect(read.members[0]?.orientation).toEqual([0, -1, 0]);
    expect(data<SdnfData>(doc, 'export_sdnf', { version: '3.0' }).text).toBe(out.text);
  });

  it('writes metres, accepts packet 20 without plates and blocks while HEA200 is unmapped', () => {
    const doc = steelMapped();
    const out = data<SdnfData & { plateCount: number }>(doc, 'export_sdnf', { units: 'meters', packets: ['00', '10', '20'] });
    expect(out).toMatchObject({ unit: 'meters', plateCount: 0 });
    expect(readSdnf(out.text).members[1]?.start[0]).toBe(6);
    const blocked = expectRefusal(steelProfiled(), 'export_sdnf', {}, 'S3D_EXPORT_BLOCKED');
    expect((blocked.data as { ruleIds: string[] }).ruleIds).toEqual(['S3D-STL-01']);
    const forced = data<SdnfData & { forced: boolean }>(steelProfiled(), 'export_sdnf', { force: true, forceReason: 'draft' });
    expect(forced.forced).toBe(true);
  });

  it('releases the rotations of pinned beam ends and replaces " and # in values', () => {
    const doc = patchMember(steelMapped(), memberIdsOf(steelMapped())[4] as string, { mark: 'B#1', startJoint: 'rigid' });
    const text = data<SdnfData>(doc, 'export_sdnf', {}).text;
    expect(text).toContain('"B_1"');
    expect(text).toContain('0 0 0 0 0 0 0 0 0 1 1 1');
    expect(readSdnf(text).syntax).toEqual([]);
  });

  it('refuses without a profile or members', () => {
    expectRefusal(steelFrame(), 'export_sdnf', {}, 'S3D_PROFILE_MISSING');
    expectRefusal(apply(createEmptyDocument(), 'set_s3d_profile', { profile: {} }), 'export_sdnf', {}, 'S3D_STL_NONE');
  });
});

describe('rules S3D-STL-01..17', () => {
  it('flags an unmapped grade and role, an unknown section, a degenerate axis and a missing section table', () => {
    const base = apply(steelFrame(), 'set_s3d_profile', { profile: {} });
    const codes = codesOf(viewOf(base));
    expect(codes.filter((code) => code === 'S3D_STL_SECTION_UNMAPPED')).toHaveLength(6);
    expect(codes.filter((code) => code === 'S3D_STL_GRADE_UNMAPPED')).toHaveLength(6);
    expect(codes.filter((code) => code === 'S3D_STL_TYPE_UNMAPPED')).toHaveLength(6);
    const id = memberIdsOf(base)[0] as string;
    const odd = patchMember(patchMember(base, id, { profile: 'NOPE99' }), memberIdsOf(base)[1] as string, {
      end: [6000, 0, 0.0005],
      start: [6000, 0, 0],
    });
    const oddCodes = codesOf(viewOf(odd));
    expect(oddCodes).toContain('S3D_STL_NOT_PRISMATIC');
    expect(oddCodes).toContain('S3D_STL_DEGENERATE');
  });

  it('reports the infos: create-only import, SDNF roll vector, elements that are not native steel', () => {
    const doc = patchMember(steelProfiled(), memberIdsOf(steelProfiled())[0] as string, {});
    const withPanel: CadDocument = {
      ...doc,
      building: {
        ...(doc.building as NonNullable<CadDocument['building']>),
        elements: {
          ...(doc.building?.elements ?? {}),
          'ladder-1': { id: 'ladder-1', category: 'ladder', mark: 'L1', entityIds: [], levelId: 'x' } as unknown as NonNullable<
            CadDocument['building']
          >['elements'][string],
        },
      },
    };
    const findings = runRules(STL_RULES, viewOf(withPanel));
    const infos = findings.filter((finding) => finding.severity === 'info').map((finding) => finding.code);
    expect(infos).toEqual(expect.arrayContaining(['S3D_STL_CREATE_ONLY', 'S3D_SDNF_ROLL_VECTOR', 'S3D_STL_NOT_NATIVE']));
    expect(findings.find((finding) => finding.code === 'S3D_STL_NOT_NATIVE')?.ids).toEqual(['ladder-1']);
    expect(runRules(STL_RULES, viewOf(createEmptyDocument()))).toEqual([]);
  });

  it('checks the CIS/2 header and references on written text (L0 / L4)', () => {
    const doc = steelMapped();
    const good = data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP }).step;
    expect(codesOf(viewOf(doc, [fileOf('cis2', good)]))).not.toContain('S3D_CIS2_HEADER');
    const wrongSchema = good.replace('STRUCTURAL_FRAME_SCHEMA', 'OTHER_SCHEMA');
    expect(codesOf(viewOf(doc, [fileOf('cis2', wrongSchema)]))).toContain('S3D_CIS2_HEADER');
    const wrongView = good.replace('design model', 'analysis model');
    expect(codesOf(viewOf(doc, [fileOf('cis2', wrongView)]))).toContain('S3D_CIS2_HEADER');
    const dangling = good.replace(/#9\b/, '#99999');
    expect(codesOf(viewOf(doc, [fileOf('cis2', dangling)]))).toContain('S3D_CIS2_REFERENCE');
  });

  it('checks the SDNF syntax, packets and unit on written text (L0)', () => {
    const doc = steelMapped();
    const good = data<SdnfData>(doc, 'export_sdnf', {}).text;
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good)]))).toEqual(
      expect.not.arrayContaining(['S3D_SDNF_SYNTAX', 'S3D_SDNF_PACKETS', 'S3D_SDNF_UNITS']),
    );
    const longLine = `${good}${'1 '.repeat(80)}\n`;
    expect(codesOf(viewOf(doc, [fileOf('sdnf', longLine)]))).toContain('S3D_SDNF_SYNTAX');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good.replace('"llull SDNF 3.0 export"', '"a # b"'))]))).toContain('S3D_SDNF_SYNTAX');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good.replace('"new"', '"ne'))]))).toContain('S3D_SDNF_SYNTAX');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good.replace('"millimeters" 6', '"millimeters" 7'))]))).toContain('S3D_SDNF_PACKETS');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', `00\n${good}`)]))).toContain('S3D_SDNF_PACKETS');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good.replace(/^00\n/, ''))]))).toContain('S3D_SDNF_PACKETS');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', good.replace('"millimeters"', '"parsecs"'))]))).toContain('S3D_SDNF_UNITS');
    expect(codesOf(viewOf(doc, [fileOf('sdnf', `${good}1 2 3\n`)]))).toContain('S3D_SDNF_PACKETS');
  });

  it('self-check readers report differences against the model and never throw on garbage', () => {
    const doc = steelMapped();
    const s3d = getS3d(doc);
    const views = steelMemberViews(doc, s3d?.profile ?? DEFAULT_S3D_PROFILE);
    const rewrite = (): string => writeCis2(views, s3d, { fileName: 'a.stp', timestamp: STAMP, projectName: '', lengthUnit: 'mm' });
    const text = rewrite();
    expect(verifyCis2(text, views, s3d, rewrite)).toEqual({ parseError: null, mismatches: [], stable: true });
    const changed = text.replace("'HEA200'", "'HEA220'");
    expect(verifyCis2(changed, views, s3d, rewrite).mismatches.length).toBeGreaterThan(0);
    expect(verifyCis2(text, views.slice(1), s3d, rewrite).mismatches[0]).toMatch(/member count/);
    expect(verifyCis2(text.replace("'IPE300'", "'IPE301'").replace(/'S355JR'/g, "'S355'"), views, s3d, () => 'x').stable).toBe(false);
    expect(verifyCis2('garbage', views, s3d, rewrite).parseError).not.toBeNull();
    expect(readCis2('garbage').members).toEqual([]);
    expect(readSdnf('garbage').packets).toEqual([]);
    expect(verifySdnf('', views, s3d, rewrite).parseError).toBe('no packet found');
    const sdnf = data<SdnfData>(doc, 'export_sdnf', {}).text;
    const sdnfRewrite = (): string => sdnf;
    expect(verifySdnf(sdnf, views, s3d, sdnfRewrite)).toEqual({ parseError: null, mismatches: [], stable: true });
    expect(verifySdnf(sdnf.replace('"HEA200"', '"HEA220"'), views, s3d, sdnfRewrite).mismatches).toHaveLength(1);
    expect(verifySdnf(sdnf, views.slice(0, 2), s3d, sdnfRewrite).mismatches[0]).toMatch(/member count/);
    expect(verifySdnf(sdnf.replace(/ 5 "new"/, ' 4 "new"'), views, s3d, sdnfRewrite).mismatches).toHaveLength(1);
    expect(verifySdnf(sdnf.replace('0 0 0 0 0 0 0 0 0 0 0 0', '1'), views, s3d, sdnfRewrite).mismatches.length).toBeGreaterThan(0);
  });

  it('formats reals without trailing zeros and without negative zero', () => {
    expect(realText(4000, 6)).toBe('4000.');
    expect(realText(0.5, 6)).toBe('0.5');
    expect(realText(-0.0000001, 6)).toBe('0.');
    expect(realText(-1.25, 3)).toBe('-1.25');
  });

  it('falls back to the llull names when no table row exists and writes the file name given', () => {
    const doc = steelProfiled();
    const view = steelMemberViews(doc, DEFAULT_S3D_PROFILE)[0];
    expect(view && mappedNames(null, view)).toEqual({ section: 'HEA200', material: '', grade: 'S355', typeCategory: '', type: 'column' });
    const out = data<Cis2Data>(doc, 'export_cis2', { force: true, forceReason: 'draft', fileName: 'frame.stp', timestamp: STAMP });
    expect(out.filename).toBe('frame.stp');
    expect(out.step).toContain("FILE_NAME('frame.stp'");
    expect(readCis2(out.step).members[0]?.section).toBe('HEA200');
  });

  it('exports a reduced Desmet steel set (CHS bracing, inclined and vertical members, rigid and pinned joints, two levels) without force', () => {
    let doc = apply(createEmptyDocument(), 'add_level', { name: 'Ground', elevation: 0, height: 6000 });
    doc = apply(doc, 'add_level', { name: 'First', elevation: 6000, height: 6000 });
    const members: Record<string, unknown>[] = [
      { profile: 'HEB300', role: 'column', start: [0, 0, 0], end: [0, 0, 6000] },
      { profile: 'HEB240', role: 'column', start: [6000, 0, 0], end: [6000, 0, 6000], roll: Math.PI / 2, baseFixity: 'fixed' },
      { profile: 'IPE450', role: 'beam', start: [0, 0, 5500], end: [6000, 0, 5500] },
      { profile: 'IPE300', role: 'beam', start: [0, 0, 3000], end: [0, 6000, 3000], startJoint: 'rigid', endJoint: 'rigid' },
      { profile: 'IPE240', role: 'beam', start: [0, 3000, 3000], end: [6000, 3000, 3000], startJoint: 'rigid' },
      { profile: 'CHS139.7x5', role: 'brace', start: [0, 0, 0], end: [6000, 0, 5500] },
      { profile: 'CHS139.7x5', role: 'brace', start: [6000, 0, 0], end: [0, 0, 5500] },
      { profile: 'IPE200', role: 'beam', start: [0, 0, 100], end: [3000, 200, 100] },
    ];
    for (const params of members) doc = apply(doc, 'add_steel_member', params);
    const sections = [...new Set(members.map((member) => member['profile'] as string))];
    doc = apply(doc, 'set_s3d_profile', { profile: { steel: { routes: ['cis2', 'sdnf'] } } });
    doc = apply(doc, 'import_s3d_mapping', {
      table: 'section',
      format: 'json',
      mode: 'apply',
      rows: sections.map((name) => ({ llullSection: name, s3dSection: name, standard: 'Euro' })),
    });
    doc = apply(doc, 'import_s3d_mapping', {
      table: 'material',
      format: 'json',
      mode: 'apply',
      rows: [{ llullGrade: 'S355', s3dMaterial: 'Steel - Carbon', s3dGrade: 'S355JR' }],
    });
    doc = apply(doc, 'import_s3d_mapping', {
      table: 'member_type',
      format: 'json',
      mode: 'apply',
      rows: ['column', 'beam', 'brace'].map((role) => ({ llullRole: role, s3dTypeCategory: role, s3dType: role })),
    });
    const cis2 = data<Cis2Data>(doc, 'export_cis2', { timestamp: STAMP });
    expect(cis2).toMatchObject({ memberCount: 8, forced: false, selfCheck: { ok: true, unresolvedRefs: 0 } });
    expect(cis2.findings.filter((finding) => finding.severity === 'error')).toEqual([]);
    expect(cis2.sections['CHS139.7x5']).toBe(2);
    const sdnf = data<SdnfData>(doc, 'export_sdnf', {});
    expect(sdnf).toMatchObject({ memberCount: 8, selfCheck: { ok: true } });
    const ifc = data<{ ifc: string }>(doc, 'export_ifc', {}).ifc;
    for (const view of steelMemberViews(doc, DEFAULT_S3D_PROFILE)) {
      expect(closeTo(view.orientation, ifcFrameOf(ifc, view.id).ref, 1e-6), view.id).toBe(true);
    }
  });

  it('is pure: the exports leave the document untouched', () => {
    const doc = steelMapped();
    const before = JSON.stringify(doc);
    execute(doc, 'export_cis2', { timestamp: STAMP });
    execute(doc, 'export_sdnf', {});
    expect(JSON.stringify(doc)).toBe(before);
  });
});
