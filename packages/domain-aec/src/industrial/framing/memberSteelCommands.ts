import type { CadDocument, Vec3 } from '@core/model/types';
import type { SteelMemberElement } from '@aec/building/types';
import type { CommandResult } from '@core/commands/types';
import { defineCommand, looseVec3, z } from '@core/commands/schema';
import { fromMm, toMetres } from '@core/model/units';
import { elementAffected, getBuilding, resolveLevel, withElement } from '../../building/model';
import { noop } from '@core/commands/noop';
import { duplicateSummary, findTwin, sameSegment } from '../../shared/duplicates';
import { commitBuilding, regenerateBuilding } from '../../building/evaluate/evaluateElements';
import { distance3 } from '@lib/vec3';
import { findProfile, type SteelProfile } from '../../steel/profiles';
import { refitPlates } from '../connections/plateSupport';
import { dropStaleConnections } from '../connections/connectionSupport';
import { reconcilePipeSupports, reconciliationNote } from '../piping/pipeSupportAttach';
import {
  MEMBER_ROLES,
  appendMembers,
  baseFixitySchema,
  fixityProblem,
  jointFixitySchema,
  nextMemberMark,
  profileSummary,
  toVec3,
} from '../common/memberSupport';
import { levelIdParam } from '../../building/levelParams';

const fixityText = (startJoint: string | undefined, endJoint: string | undefined, baseFixity: string | undefined): string =>
  [
    startJoint === 'rigid' ? 'rigid start joint' : '',
    endJoint === 'rigid' ? 'rigid end joint' : '',
    baseFixity === 'fixed' ? 'fixed base' : '',
  ]
    .filter((part) => part !== '')
    .map((part) => `, ${part}`)
    .join('');

/**
 * @affects creates 1 steel member (exact section mesh on its role layer)
 * @failure unknown profile / role, zero length, unknown level, asBuilt naming an extraction that is not in doc.scan.extractions -> no-op
 */
export const addSteelMember = defineCommand({
  name: 'add_steel_member',
  description:
    'Add a steel member with a catalogue section (e.g. "HEA300", "IPE400", "CHS76.1x3.6") between two 3D points [x, y, z] (z above the ' +
    'level). Role sets the layer, mark and IFC class: column, rafter, beam, brace, purlin, rail (side rail / girt) or crane (runway ' +
    'beam). Section depth points up for beams and along +X for vertical columns (roll π/2 turns it along +Y); roll (radians) turns it ' +
    'about the axis. Beams may declare startJoint / endJoint "rigid" (moment connection to the column they frame into; default pinned) ' +
    'and columns baseFixity "fixed" (column foot restrains rotation; default pinned or the base plate fixity): check_steel_members ' +
    'analyses rigidly connected beams and columns as planar moment frames. Refused if an identical member (section, role, roll, end ' +
    'points in either direction) already exists on the level.',
  params: z.object({
    profile: z
      .string()
      .describe(
        'Catalogue section name (list_steel_profiles) or a BUILT-UP plate section: "WI<h>x<b>x<tw>x<tf>" = welded I / H (depth over flanges, flange width, web and flange thickness, mm, e.g. WI800x300x10x20) or "CAN<D>x<t>" = fabricated can tube (outside diameter, wall, mm, e.g. CAN600x12). Constant section; no tapered webs or cones.',
      ),
    start: looseVec3('Axis start [x, y, z], z relative to the level; [x, y] means z = 0.'),
    end: looseVec3('Axis end [x, y, z]; [x, y] means z = 0.'),
    role: z
      .enum([...MEMBER_ROLES])
      .optional()
      .describe('Structural role. Default beam.'),
    roll: z.number().optional().describe('Section rotation about the axis, radians. Default 0.'),
    levelId: levelIdParam,
    material: z.string().optional().describe('Steel grade. Default S355.'),
    note: z.string().optional().describe('Note carried to the member schedule.'),
    startJoint: jointFixitySchema
      .optional()
      .describe('Beams only: joint at the start end: "pinned" (default) or "rigid" (moment connection to the column it frames into).'),
    endJoint: jointFixitySchema.optional().describe('Beams only: joint at the end end: "pinned" (default) or "rigid".'),
    baseFixity: baseFixitySchema
      .optional()
      .describe(
        'Columns only: "pinned" (default; or the fixity of its base plate) or "fixed" (the foot restrains rotation in check_steel_members).',
      ),
    asBuilt: z
      .object({
        extractionId: z.string().describe('Extraction record id in doc.scan.extractions.'),
        unverified: z.boolean().describe('Whether the scan-derived geometry is unverified.'),
      })
      .optional()
      .describe(
        'Set by commit_asbuilt_extraction: marks the member as scan-derived (as-built). Do not set it by hand: the extraction record must already exist.',
      ),
  }),
  run: (
    doc,
    { profile, start, end, role = 'beam', roll = 0, levelId, material, note, startJoint, endJoint, baseFixity, asBuilt },
  ): CommandResult => {
    const from = toVec3(start);
    const to = toVec3(end);
    if (!from || !to) return noop(doc, 'add_steel_member failed: start and end must be [x, y, z].');
    const problem = fixityProblem(role, { startJoint, endJoint, baseFixity });
    if (problem) return noop(doc, `add_steel_member failed: ${problem}.`);
    const resolution = resolveLevel(doc, getBuilding(doc), levelId);
    if (!resolution.ok) return noop(doc, `add_steel_member failed: ${resolution.reason}.`);
    if (asBuilt !== undefined && !(doc.scan !== undefined && Object.hasOwn(doc.scan.extractions, asBuilt.extractionId)))
      return noop(doc, `add_steel_member failed: asBuilt.extractionId '${asBuilt.extractionId}' is not an extraction of this document.`);
    const memberTwin = findTwin(
      resolution.building,
      'member',
      resolution.level.id,
      (element) =>
        element.profile === (findProfile(profile)?.name ?? profile) &&
        element.role === role &&
        element.roll === roll &&
        sameSegment(element.start, element.end, from, to),
    );
    if (memberTwin) return noop(doc, duplicateSummary('add_steel_member', memberTwin, `a ${role} ${profile} between these points`));
    const added = appendMembers(resolution.building, resolution.level.id, [
      { role, profile, start: from, end: to, roll, material, note, startJoint, endJoint, baseFixity, asBuilt },
    ]);
    if ('reason' in added) return noop(doc, `add_steel_member failed: ${added.reason}.`);
    const section = findProfile(profile) as SteelProfile;
    const length = distance3(to, from);
    const metres = toMetres(doc, length);
    return commitBuilding(
      doc,
      added.building,
      added.ids,
      (document) =>
        `Added ${role} ${document.building?.elements[added.ids[0] as string]?.mark ?? ''} (${added.ids[0] ?? ''}) ${profileSummary(section)}, length ${length.toFixed(1)} ${doc.units}, ${(metres * section.massPerMetre).toFixed(1)} kg${fixityText(startJoint, endJoint, baseFixity)}.`,
      { elementId: added.ids[0] },
    );
  },
});

const shiftZ = (point: Vec3, dz: number): Vec3 => [point[0], point[1], point[2] + dz];

/** Axis z change that keeps the top of a horizontal member when its section depth changes; 0 unless roll is 0 or π (mod 2π). */
function topOfSteelShift(doc: Pick<CadDocument, 'units'>, member: SteelMemberElement, section: SteelProfile): number {
  const old = findProfile(member.profile);
  const horizontal = Math.abs(member.end[2] - member.start[2]) < 1e-9;
  const turns = Math.abs(member.roll) / Math.PI;
  const flat = Math.abs(turns - Math.round(turns)) < 1e-6;
  if (!old || !horizontal || !flat) return 0;
  return fromMm(doc, (old.h - section.h) / 2);
}

type Fixities = { [K in 'startJoint' | 'endJoint' | 'baseFixity']: SteelMemberElement[K] | undefined };

function fixitiesOf(
  nextRole: SteelMemberElement['role'],
  requested: Fixities,
  previous: Fixities,
): { [K in keyof Fixities]?: NonNullable<Fixities[K]> } {
  const startJoint = requested.startJoint ?? previous.startJoint;
  const endJoint = requested.endJoint ?? previous.endJoint;
  const baseFixity = requested.baseFixity ?? previous.baseFixity;
  return {
    ...(nextRole === 'beam' && startJoint ? { startJoint } : {}),
    ...(nextRole === 'beam' && endJoint ? { endJoint } : {}),
    ...(nextRole === 'column' && baseFixity ? { baseFixity } : {}),
  };
}

/** @failure unknown member / profile / role, zero length -> no-op */
export const updateSteelMember = defineCommand({
  name: 'update_steel_member',
  description:
    'Edit a steel member: change its section (e.g. upsize IPE400 → IPE450; a horizontal member with roll 0 or π keeps its top of steel, other rolls keep the axis height), end points, role, roll, grade, note, ' +
    'beam joints (startJoint / endJoint pinned | rigid) or column baseFixity (pinned | fixed). Pipe supports ' +
    'bearing on the member re-check their reach: kept (pedestal / rod updated), re-attached to other steel, or ' +
    'unattached (the summary says which).',
  params: z.object({
    memberId: z.string().describe('Member element id, e.g. "member-3".'),
    profile: z.string().optional().describe('New catalogue section.'),
    start: looseVec3('New axis start [x, y, z]; [x, y] means z = 0.').optional(),
    end: looseVec3('New axis end [x, y, z]; [x, y] means z = 0.').optional(),
    role: z
      .enum([...MEMBER_ROLES])
      .optional()
      .describe('New role.'),
    roll: z.number().optional().describe('New roll, radians.'),
    material: z.string().optional().describe('New steel grade.'),
    note: z.string().optional().describe('New schedule note.'),
    startJoint: jointFixitySchema.optional().describe('Beams only: new joint at the start end, "pinned" or "rigid" (moment connection).'),
    endJoint: jointFixitySchema.optional().describe('Beams only: new joint at the end end, "pinned" or "rigid".'),
    baseFixity: baseFixitySchema.optional().describe('Columns only: new base fixity, "pinned" or "fixed".'),
    keepTopOfSteel: z
      .boolean()
      .optional()
      .describe(
        'Horizontal members with a new profile and no new start / end: shift the axis down by half the depth increase (up for a ' +
          'decrease) so the top of steel stays where it was, e.g. under a grating. Default false (the axis stays).',
      ),
  }),
  run: (
    doc,
    { memberId, profile, start, end, role, roll, material, note, startJoint, endJoint, baseFixity, keepTopOfSteel = false },
  ): CommandResult => {
    const building = getBuilding(doc);
    const member = building.elements[memberId];
    if (member?.category !== 'member') return noop(doc, `update_steel_member failed: no member '${memberId}'.`);
    const section = findProfile(profile ?? member.profile);
    if (!section) return noop(doc, `update_steel_member failed: unknown steel profile '${profile ?? ''}'.`);
    const topShift = keepTopOfSteel && start === undefined && end === undefined ? topOfSteelShift(doc, member, section) : 0;
    const from = start !== undefined ? toVec3(start) : shiftZ(member.start, topShift);
    const to = end !== undefined ? toVec3(end) : shiftZ(member.end, topShift);
    if (!from || !to) return noop(doc, 'update_steel_member failed: start/end must be [x, y, z] (or [x, y] with z = 0).');
    if (distance3(to, from) === 0) return noop(doc, 'update_steel_member failed: start and end would coincide.');
    const nextRole = role ?? member.role;
    const problem = fixityProblem(nextRole, { startJoint, endJoint, baseFixity });
    if (problem) return noop(doc, `update_steel_member failed: ${problem}.`);
    const { startJoint: oldStart, endJoint: oldEnd, baseFixity: oldBase, ...rest } = member;
    const fixities = fixitiesOf(
      nextRole,
      { startJoint, endJoint, baseFixity },
      { startJoint: oldStart, endJoint: oldEnd, baseFixity: oldBase },
    );
    const updated: SteelMemberElement = {
      ...rest,
      ...fixities,
      profile: section.name,
      start: from,
      end: to,
      role: nextRole,
      mark: nextRole !== member.role ? nextMemberMark(building, nextRole) : member.mark,
      roll: roll ?? member.roll,
      material: material?.trim() || member.material,
      ...(note !== undefined ? { note } : {}),
    };
    const sameFields = (Object.keys(updated) as Array<keyof SteelMemberElement>).every(
      (key) => JSON.stringify(updated[key]) === JSON.stringify(member[key]),
    );
    if (sameFields && Object.keys(member).length === Object.keys(updated).length) {
      return noop(doc, `update_steel_member: ${memberId} already has these values; nothing changed.`);
    }
    const refit = refitPlates(doc, withElement(building, updated), updated, member.profile);
    const stale = dropStaleConnections(refit.building, memberId, fromMm(doc, 10));
    const supports = reconcilePipeSupports(doc, stale.building);
    const document = regenerateBuilding(doc, supports.building);
    const removedIds = [...refit.removed, ...stale.removed];
    const plateNote =
      refit.resized.length > 0
        ? ` Base plate(s) ${refit.resized.join(', ')} re-sized.`
        : refit.removed.length > 0
          ? ` Base plate(s) ${refit.removed.join(', ')} removed (no longer a column).`
          : '';
    return {
      document,
      summary:
        `Updated ${updated.role} ${updated.mark} (${memberId}): ` +
        `${profileSummary(section)}${topShift !== 0 ? `, axis moved ${topShift > 0 ? 'up' : 'down'} ${Math.abs(topShift).toFixed(1)} ${doc.units} to keep the top of steel` : ''}.${plateNote}${stale.removed.length > 0 ? ` Moment connection(s) ${stale.removed.join(', ')} removed (joint no longer exists).` : ''}${reconciliationNote(supports)}`,
      affected: [
        ...elementAffected(document, [
          memberId,
          ...refit.resized,
          ...[...supports.reattached, ...supports.detached].map((change) => change.id),
        ]),
        ...removedIds,
        ...removedIds.flatMap((id) => building.elements[id]?.entityIds ?? []),
      ],
    };
  },
});
