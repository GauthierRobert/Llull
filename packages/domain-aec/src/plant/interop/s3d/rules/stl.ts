/**
 * S3D-STL-nn rules (plant 11 S3D, TECHNICAL_SPEC §6): steel members of the CIS/2 and SDNF routes. Ids, codes, layers, severities and grades equal
 * validation/data/s3d_rules.json (contract-tested). Checks are pure and never throw.
 */

import { getBuilding } from '../../../../building/model';
import { DEFAULT_S3D_PROFILE } from '../model';
import { lookupRow } from '../view';
import { MIN_AXIS_MM, orientationProblem, steelMemberViews, type SteelMemberView } from '../steel/memberView';
import { SDNF_UNITS } from '../steel/sdnfWrite';
import { cachedCis2, cachedSdnf } from '../steel/steelParse';
import { defineRule, type S3dRuleInit } from './define';
import type { S3dHit, S3dRule, S3dRuleView, WrittenFile } from './types';

const viewCache = new WeakMap<S3dRuleView, readonly SteelMemberView[]>();

/** Steel members in scope of a rule view (cached per view: 17 rules read the same projection). */
function membersIn(view: S3dRuleView): readonly SteelMemberView[] {
  const cached = viewCache.get(view);
  if (cached !== undefined) return cached;
  const members = steelMemberViews(view.doc, view.s3d?.profile ?? DEFAULT_S3D_PROFILE, view.scope);
  viewCache.set(view, members);
  return members;
}

const filesOf = (view: S3dRuleView, format: WrittenFile['format']): readonly WrittenFile[] =>
  (view.written ?? []).filter((file) => file.route === 'steel' && file.format === format);

const perMember =
  (failure: (member: SteelMemberView, view: S3dRuleView) => string | null) =>
  (view: S3dRuleView): S3dHit[] =>
    membersIn(view).flatMap((member) => {
      const message = failure(member, view);
      return message === null ? [] : [{ ids: [member.id], message }];
    });

const perFile =
  (format: WrittenFile['format'], failure: (file: WrittenFile) => string | null) =>
  (view: S3dRuleView): S3dHit[] =>
    filesOf(view, format).flatMap((file) => {
      const message = failure(file);
      return message === null ? [] : [{ paths: [file.name], message }];
    });

type RuleMeta = Omit<S3dRuleInit, 'routes' | 'check'>;

const rule = (meta: RuleMeta, check: S3dRule['check']): S3dRule => defineRule({ ...meta, routes: ['steel'], check });

const NOT_NATIVE = ['plate', 'grating', 'railing', 'ladder', 'steelStair', 'radialStair', 'stair', 'panel'];

const finite = (values: readonly number[]): boolean => values.every((value) => Number.isFinite(value));

export const STL_RULES: readonly S3dRule[] = [
  rule(
    {
      id: 'S3D-STL-01',
      code: 'S3D_STL_SECTION_UNMAPPED',
      layer: 'L3',
      severity: 'error',
      grade: 'L',
      sources: ['S19'],
      fixHint: 'import_s3d_mapping table section: add a row for the llull section',
    },
    perMember((member, view) =>
      lookupRow(view.s3d, 'section', { llullSection: member.section }) === null
        ? `member ${member.id} (${member.mark}) section ${member.section} has no section row`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-02',
      code: 'S3D_STL_GRADE_UNMAPPED',
      layer: 'L3',
      severity: 'error',
      grade: 'L',
      sources: ['S19'],
      fixHint: 'import_s3d_mapping table material: add a row for the llull grade',
    },
    perMember((member, view) =>
      lookupRow(view.s3d, 'material', { llullGrade: member.grade }) === null
        ? `member ${member.id} (${member.mark}) grade ${member.grade} has no material row`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-03',
      code: 'S3D_STL_TYPE_UNMAPPED',
      layer: 'L3',
      severity: 'warning',
      grade: 'B',
      sources: ['S19'],
      fixHint: 'import_s3d_mapping table member_type: add a row for the role',
    },
    perMember((member, view) =>
      lookupRow(view.s3d, 'member_type', { llullRole: member.role }) === null
        ? `member ${member.id} (${member.mark}) role ${member.role} has no member_type row`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-04',
      code: 'S3D_STL_NOT_PRISMATIC',
      layer: 'L1',
      severity: 'error',
      grade: 'L',
      sources: ['S29'],
      fixHint: 'use a catalogue section (list_steel_profiles) and finite end points',
    },
    perMember((member) =>
      !member.profileKnown || !finite([...member.start, ...member.end])
        ? `member ${member.id} (${member.mark}) is not a straight member with a catalogue section (${member.section})`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-05',
      code: 'S3D_STL_DEGENERATE',
      layer: 'L1',
      severity: 'error',
      grade: 'L',
      sources: [],
      fixHint: 'update_steel_member with end points at least 1 mm apart',
    },
    perMember((member) =>
      !(member.lengthMm >= MIN_AXIS_MM)
        ? `member ${member.id} (${member.mark}) axis is ${member.lengthMm} mm long (minimum ${MIN_AXIS_MM})`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-06',
      code: 'S3D_STL_ORIENTATION',
      layer: 'L1',
      severity: 'error',
      grade: 'L',
      sources: [],
      fixHint: 'update_steel_member with a finite roll',
    },
    perMember((member) => {
      const problem = orientationProblem(member.axis, member.orientation);
      return problem === null ? null : `member ${member.id} (${member.mark}): ${problem}`;
    }),
  ),
  rule(
    {
      id: 'S3D-STL-07',
      code: 'S3D_STL_MIRRORED',
      layer: 'L1',
      severity: 'error',
      grade: 'L',
      sources: [],
      fixHint: 'rebuild the member without mirroring',
    },
    perMember((member) =>
      member.determinant < 0 || Number.isNaN(member.determinant)
        ? `member ${member.id} (${member.mark}) frame is not right-handed (determinant ${member.determinant})`
        : null,
    ),
  ),
  rule(
    {
      id: 'S3D-STL-08',
      code: 'S3D_STL_CARDINAL',
      layer: 'L2',
      severity: 'warning',
      grade: 'C',
      sources: [],
      fixHint: 'add 5 to profile.steel.cardinalPoints once the target accepts it',
    },
    (view) => {
      const allowed = view.s3d?.profile.steel.cardinalPoints ?? DEFAULT_S3D_PROFILE.steel.cardinalPoints;
      const outside = membersIn(view).filter((member) => !allowed.includes(member.cardinalPoint));
      return outside.length === 0
        ? []
        : [
            {
              ids: outside.map((member) => member.id),
              message: `written cardinal point ${outside[0]?.cardinalPoint} is not in profile.steel.cardinalPoints`,
            },
          ];
    },
  ),
  rule(
    { id: 'S3D-STL-09', code: 'S3D_STL_ID', layer: 'L1', severity: 'error', grade: 'L', sources: [], fixHint: 'member ids must be unique' },
    (view) => {
      const seen = new Map<string, string>();
      const hits: S3dHit[] = [];
      for (const member of membersIn(view)) {
        const other = seen.get(member.guid);
        if (other !== undefined)
          hits.push({ ids: [other, member.id], message: `members ${other} and ${member.id} share the GUID ${member.guid}` });
        else seen.set(member.guid, member.id);
      }
      return hits;
    },
  ),
  rule(
    {
      id: 'S3D-STL-10',
      code: 'S3D_STL_NOT_NATIVE',
      layer: 'L2',
      severity: 'info',
      grade: 'C',
      sources: [],
      fixHint: 'send plates, gratings, stairs, ladders and railings in the reference IFC route',
    },
    (view) => {
      const ids = Object.values(getBuilding(view.doc).elements)
        .filter((element) => NOT_NATIVE.includes(element.category))
        .map((element) => element.id);
      return ids.length === 0 || membersIn(view).length === 0
        ? []
        : [{ ids, message: `${ids.length} plate / grating / stair / ladder / railing element(s) are not exported as native steel` }];
    },
  ),
  rule(
    {
      id: 'S3D-STL-11',
      code: 'S3D_STL_CREATE_ONLY',
      layer: 'L2',
      severity: 'info',
      grade: 'B',
      sources: ['S20'],
      fixHint: 'import into an empty parent system, or delete the earlier import first',
    },
    (view) =>
      membersIn(view).length === 0
        ? []
        : [{ message: 'Import Structure creates objects and does not update them: importing this file again may duplicate the members' }],
  ),
  rule(
    {
      id: 'S3D-STL-12',
      code: 'S3D_CIS2_HEADER',
      layer: 'L0',
      severity: 'error',
      grade: 'L',
      sources: [],
      fixHint: 'writer bug: report it',
    },
    perFile('cis2', (file) => {
      const read = cachedCis2(file.content);
      if (read.schema !== 'STRUCTURAL_FRAME_SCHEMA')
        return `${file.name}: FILE_SCHEMA is "${read.schema}", expected STRUCTURAL_FRAME_SCHEMA`;
      return /design/i.test(read.description) ? null : `${file.name}: FILE_DESCRIPTION "${read.description}" does not name the design view`;
    }),
  ),
  rule(
    {
      id: 'S3D-STL-13',
      code: 'S3D_CIS2_REFERENCE',
      layer: 'L4',
      severity: 'error',
      grade: 'L',
      sources: [],
      fixHint: 'writer bug: report it',
    },
    perFile('cis2', (file) => {
      const read = cachedCis2(file.content);
      return read.unresolvedRefs === 0 ? null : `${file.name}: ${read.unresolvedRefs} reference(s) #n do not resolve`;
    }),
  ),
  rule(
    {
      id: 'S3D-STL-14',
      code: 'S3D_SDNF_SYNTAX',
      layer: 'L0',
      severity: 'error',
      grade: 'B',
      sources: ['S23'],
      fixHint: 'writer bug: report it',
    },
    perFile('sdnf', (file) => {
      const { syntax } = cachedSdnf(file.content);
      return syntax.length === 0
        ? null
        : `${file.name}: ${syntax.slice(0, 3).join('; ')}${syntax.length > 3 ? ` (+${syntax.length - 3} more)` : ''}`;
    }),
  ),
  rule(
    {
      id: 'S3D-STL-15',
      code: 'S3D_SDNF_PACKETS',
      layer: 'L0',
      severity: 'error',
      grade: 'B',
      sources: ['S25', 'S23'],
      fixHint: 'writer bug: report it',
    },
    perFile('sdnf', (file) => {
      const read = cachedSdnf(file.content);
      if (read.packets[0] !== '00' || read.packets.filter((id) => id === '00').length !== 1)
        return `${file.name}: Packet 00 must come first and appear once (found ${read.packets.join(', ') || 'none'})`;
      return read.headerCount === read.members.length && read.errors.length === 0
        ? null
        : `${file.name}: Packet 10 header counts ${read.headerCount} member(s) but holds ${read.members.length}${read.errors.length > 0 ? ` (${read.errors[0]})` : ''}`;
    }),
  ),
  rule(
    {
      id: 'S3D-STL-16',
      code: 'S3D_SDNF_ROLL_VECTOR',
      layer: 'L2',
      severity: 'info',
      grade: 'B',
      sources: ['S26'],
      fixHint: 'none: rotation stays 0 and the roll is in the orientation vector',
    },
    (view) =>
      membersIn(view).length === 0 || !(view.s3d?.profile.steel.routes ?? DEFAULT_S3D_PROFILE.steel.routes).includes('sdnf')
        ? []
        : [{ message: 'SDNF roll is written as the orientation vector with section rotation 0 (rotation is limited to 0, 90, 180, 270)' }],
  ),
  rule(
    {
      id: 'S3D-STL-17',
      code: 'S3D_SDNF_UNITS',
      layer: 'L0',
      severity: 'error',
      grade: 'B',
      sources: ['S26'],
      fixHint: 'writer bug: report it',
    },
    perFile('sdnf', (file) => {
      const { units } = cachedSdnf(file.content);
      return (SDNF_UNITS as readonly string[]).includes(units)
        ? null
        : `${file.name}: unit "${units}" is not one of ${SDNF_UNITS.join(', ')}`;
    }),
  ),
];
