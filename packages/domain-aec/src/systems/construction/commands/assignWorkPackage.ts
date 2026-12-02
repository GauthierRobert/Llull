import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { canonicalMembers, isMemberRefusal, membersParam } from '../members';
import {
  getConstruction,
  membersOf,
  packageOf,
  packagesOf,
  withConstruction,
  type ResolvedMembers,
  type WorkPackage,
} from '../model';

const NAME = 'assign_work_package';
const LISTS = ['spaceIds', 'systems', 'objectIds'] as const;

const same = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/** The member lists of `current` changed by `change` under `mode`; removal matches the ids as given too, so a member whose object is gone can still be dropped. */
function apply(
  current: ResolvedMembers,
  change: ResolvedMembers,
  given: ResolvedMembers,
  mode: 'add' | 'remove' | 'replace',
): ResolvedMembers {
  const out = { spaceIds: current.spaceIds, systems: current.systems, objectIds: current.objectIds };
  for (const list of LISTS) {
    if (mode === 'replace') out[list] = change[list];
    else if (mode === 'add') out[list] = [...current[list], ...change[list].filter((id) => !current[list].includes(id))];
    else out[list] = current[list].filter((id) => !change[list].includes(id) && !given[list].includes(id));
  }
  return out;
}

/**
 * @affects doc.systems.construction.packages[packageId].members (and, with exclusive, the objectIds of the other IWPs that held the objects)
 * @invariant ids are canonical (as define_work_package); a repeat, or a removal of what is not a member, changes nothing and affects nothing; exclusive only moves explicit objectIds, a space or system membership of another IWP is left and reported by work_package_report
 * @failure unknown package -> CWP_UNKNOWN; add / remove without members -> CWP_MEMBERS_EMPTY; add / replace of an unknown space / system / object -> CWP_SPACE_UNKNOWN / CWP_SYSTEM_UNKNOWN / CWP_SYSTEM_AMBIGUOUS / CWP_OBJECT_UNKNOWN / CWP_OBJECT_NOT_INSTALLABLE
 */
export const assignWorkPackage = defineCommand({
  name: NAME,
  description:
    'Change the members of a work package: mode add (default) appends spaces / systems / objects, remove drops them (also those whose object no longer exists), replace sets the lists exactly (an empty list clears it). ' +
    'members are references as in define_work_package (ids, names, marks) and are stored as ids. exclusive true (iwp only) takes the added objectIds out of every other IWP so each stays in exactly one. ' +
    'Returns data = { packageId, added, removed, takenFrom [{ packageId, objectIds }] }; affected = the packages changed ([] when nothing changed). Next: work_package_report.',
  params: z.object({
    packageId: z.string().min(1).describe('Package id (define_work_package).'),
    members: membersParam,
    mode: z.enum(['add', 'remove', 'replace']).optional().describe('add (default), remove or replace.'),
    exclusive: z.boolean().optional().describe('With mode add on an iwp: also remove the added objectIds from the other IWPs.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refuseConstruction(doc, NAME, code, message, ids, paths);
    const mode = params.mode ?? 'add';
    const slice = getConstruction(doc);
    const pkg = packageOf(slice, params.packageId);
    if (pkg === undefined) return fail('CWP_UNKNOWN', `no package "${params.packageId}"`, [params.packageId], ['packageId']);
    const given = membersOf(params.members);
    if (mode !== 'replace' && LISTS.every((list) => given[list].length === 0))
      return fail('CWP_MEMBERS_EMPTY', `${mode} needs at least one space, system or object`, [], ['members']);
    const change = mode === 'remove' ? given : canonicalMembers(doc, params.members);
    if (isMemberRefusal(change)) return fail(change.code, change.message, change.ids, [change.path]);
    const before = membersOf(pkg.members);
    const after = apply(before, change, given, mode);
    const takenFrom: Array<{ packageId: string; objectIds: string[] }> = [];
    const edited = new Map<string, WorkPackage>();
    if (params.exclusive === true && mode === 'add' && pkg.kind === 'iwp')
      for (const other of packagesOf(slice)) {
        if (other.id === pkg.id || other.kind !== 'iwp') continue;
        const held = membersOf(other.members);
        const moved = held.objectIds.filter((id) => change.objectIds.includes(id));
        if (moved.length === 0) continue;
        takenFrom.push({ packageId: other.id, objectIds: moved });
        edited.set(other.id, { ...other, members: { ...held, objectIds: held.objectIds.filter((id) => !moved.includes(id)) } });
      }
    const unchanged = LISTS.every((list) => same(before[list], after[list])) && edited.size === 0;
    if (unchanged)
      return {
        document: doc,
        summary: `${NAME}: ${pkg.id} already holds these members (mode ${mode}); nothing changed.`,
        affected: [],
        data: {
          packageId: pkg.id,
          added: { spaceIds: [], systems: [], objectIds: [] },
          removed: { spaceIds: [], systems: [], objectIds: [] },
          takenFrom,
        },
      };
    edited.set(pkg.id, { ...pkg, members: after });
    const packages = { ...slice.packages, ...Object.fromEntries(edited) };
    const diff = (a: ResolvedMembers, b: ResolvedMembers): Record<string, string[]> =>
      Object.fromEntries(LISTS.map((list) => [list, a[list].filter((id) => !b[list].includes(id))]));
    return {
      document: withConstruction(doc, { ...slice, packages }),
      summary: `${NAME}: ${pkg.id} (${mode}) now holds ${after.spaceIds.length} space(s), ${after.systems.length} system(s), ${after.objectIds.length} object(s)${takenFrom.length === 0 ? '' : `; objects taken from ${takenFrom.map((row) => row.packageId).join(', ')}`}.`,
      affected: [pkg.id, ...takenFrom.map((row) => row.packageId)],
      data: { packageId: pkg.id, added: diff(after, before), removed: diff(before, after), takenFrom },
    };
  },
});
