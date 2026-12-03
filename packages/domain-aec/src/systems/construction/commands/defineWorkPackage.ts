import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { canonicalMembers, isMemberRefusal, membersParam } from '../members';
import {
  MAX_ID_LENGTH,
  PACKAGE_KINDS,
  PARENT_KIND,
  RESERVED_IDS,
  getConstruction,
  packageOf,
  scheduleProblem,
  withConstruction,
  type WorkPackage,
} from '../model';

const NAME = 'define_work_package';

/**
 * @affects doc.systems.construction.packages[id] (one new package, appended to the order)
 * @invariant stored members are ids (a space id, a pipe line / HVAC system id, an object id), never names or tags, so a rename never breaks a package; quantities are never stored
 * @failure blank / reserved id -> CWP_ID_INVALID; id in use -> CWP_ID_DUPLICATE; unknown parent or a parent of the wrong kind -> CWP_PARENT_INVALID; unknown space / system / object -> CWP_SPACE_UNKNOWN / CWP_SYSTEM_UNKNOWN / CWP_SYSTEM_AMBIGUOUS / CWP_OBJECT_UNKNOWN / CWP_OBJECT_NOT_INSTALLABLE
 */
export const defineWorkPackage = defineCommand({
  name: NAME,
  description:
    'Define a construction work package (AWP breakdown) as document data: kind cwa (construction work area, a root), cwp (construction work package, under a cwa), ewp (engineering work package, under a cwp) or ' +
    'iwp (installation work package, under a cwp); the parent is optional but, when given, must be of the kind above it. members: spaceIds (objects whose centroid is in the space), systems (a pipe line or HVAC system: all its runs) ' +
    'and objectIds (building elements, runs, cables), all resolved to ids now and re-read at report time. Every installable object should be in exactly one IWP (work_package_report, todo_list: CWP_UNASSIGNED, CWP_DOUBLE_ASSIGNED). ' +
    'Returns data = { package { id, kind, name, parentId, members { spaceIds, systems, objectIds } } }; affected = [id]. Next: assign_work_package to change the members, work_package_report for quantities.',
  params: z.object({
    id: z.string().min(1).max(MAX_ID_LENGTH).describe('Unique package id, e.g. "IWP-PIPE-01" (not __proto__, constructor or prototype).'),
    kind: z
      .enum(PACKAGE_KINDS)
      .describe('cwa work area (root) > cwp work package > iwp installation package; ewp engineering package under a cwp.'),
    name: z.string().min(1).max(MAX_ID_LENGTH).optional().describe('Free label, e.g. "Pipe rack 1 piping".'),
    parentId: z
      .string()
      .min(1)
      .max(MAX_ID_LENGTH)
      .optional()
      .describe('Id of the parent package: a cwa for a cwp, a cwp for an ewp or iwp.'),
    members: membersParam.optional(),
    plannedStart: z.string().optional().describe('Planned start, calendar date yyyy-mm-dd (with plannedEnd).'),
    plannedEnd: z.string().optional().describe('Planned end, calendar date yyyy-mm-dd, not before plannedStart (set both or neither).'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConstruction(doc, NAME, code, message, ids, paths);
    if (RESERVED_IDS.has(params.id)) return fail('CWP_ID_INVALID', `"${params.id}" is a reserved name`, [], ['id']);
    const slice = getConstruction(doc);
    if (packageOf(slice, params.id) !== undefined) return fail('CWP_ID_DUPLICATE', `a package ${params.id} exists`, [params.id], ['id']);
    if (params.parentId !== undefined) {
      const parent = packageOf(slice, params.parentId);
      const wanted = PARENT_KIND[params.kind];
      if (parent === undefined) return fail('CWP_PARENT_INVALID', `no package "${params.parentId}"`, [params.parentId], ['parentId']);
      if (parent.kind !== wanted)
        return fail(
          'CWP_PARENT_INVALID',
          `a ${params.kind} hangs under ${wanted === null ? 'nothing (it is a root)' : `a ${wanted}`}, not under the ${parent.kind} ${parent.id}`,
          [parent.id],
          ['parentId'],
        );
    }
    const late = scheduleProblem(params.plannedStart, params.plannedEnd);
    if (late !== null) return fail('CWP_SCHEDULE_INVALID', late, [], ['plannedStart']);
    const members = canonicalMembers(doc, params.members ?? {});
    if (isMemberRefusal(members)) return fail(members.code, members.message, members.ids, [members.path]);
    const pkg: WorkPackage = {
      id: params.id,
      kind: params.kind,
      ...(params.name === undefined ? {} : { name: params.name }),
      ...(params.parentId === undefined ? {} : { parentId: params.parentId }),
      ...(params.plannedStart === undefined || params.plannedEnd === undefined
        ? {}
        : { plannedStart: params.plannedStart, plannedEnd: params.plannedEnd }),
      members,
    };
    return {
      document: withConstruction(doc, { ...slice, packages: { ...slice.packages, [pkg.id]: pkg }, order: [...slice.order, pkg.id] }),
      summary: `${NAME}: ${pkg.kind} ${pkg.id}${pkg.parentId === undefined ? '' : ` under ${pkg.parentId}`} with ${members.spaceIds.length} space(s), ${members.systems.length} system(s), ${members.objectIds.length} object(s).`,
      affected: [pkg.id],
      data: { package: { id: pkg.id, kind: pkg.kind, name: pkg.name ?? null, parentId: pkg.parentId ?? null, members } },
    };
  },
});
