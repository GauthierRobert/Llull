import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { getPiping } from '../../../plant/piping/model';
import { getHvac } from '../../hvac/model';
import { getSpaces, spacesOf } from '../../spaces/model';
import { refuseConstruction } from '../codes';
import { installables } from '../installables';
import { MAX_ID_LENGTH, RESERVED_IDS, getConstruction, packageOf, withConstruction, type PackageMembers, type WorkPackage } from '../model';
import { workPackageReport } from '../report';

const NAME = 'generate_work_packages';
const MAX_GROUPS = 1000;
const GROUPS = ['space', 'system', 'discipline'] as const;
const DISCIPLINES = ['piping', 'hvac', 'electrical', 'structure', 'equipment'] as const;

/** The discipline an installable kind belongs to. */
function disciplineOf(kind: string): (typeof DISCIPLINES)[number] {
  if (kind === 'pipeRun' || kind === 'pipe') return 'piping';
  if (kind === 'ductRun') return 'hvac';
  if (kind === 'containmentRun' || kind === 'cable' || kind === 'tray') return 'electrical';
  return kind === 'equipment' ? 'equipment' : 'structure';
}

const slug = (text: string): string => text.replaceAll(/[^A-Za-z0-9._-]+/g, '_');

interface Group {
  readonly name: string;
  readonly members: PackageMembers;
}

function groupsOf(
  doc: Parameters<typeof getSpaces>[0] & Parameters<typeof getPiping>[0] & Parameters<typeof installables>[0],
  by: (typeof GROUPS)[number],
  spaceKinds: readonly string[],
  onlyUnassigned: boolean,
): Group[] {
  if (by === 'space')
    return spacesOf(getSpaces(doc))
      .filter((space) => spaceKinds.includes(space.kind))
      .map((space) => ({ name: space.name, members: { spaceIds: [space.id] } }));
  if (by === 'system') {
    const piping = getPiping(doc);
    const hvac = getHvac(doc);
    return [
      ...piping.lineOrder.flatMap((id) =>
        piping.lines[id] === undefined ? [] : [{ name: piping.lines[id].lineNumber, members: { systems: [id] } }],
      ),
      ...hvac.systemOrder.flatMap((id) =>
        hvac.systems[id] === undefined ? [] : [{ name: hvac.systems[id].name, members: { systems: [id] } }],
      ),
    ];
  }
  const unassigned = onlyUnassigned
    ? new Set(
        workPackageReport(doc)
          .findings.filter((finding) => finding.code === 'CWP_UNASSIGNED')
          .flatMap((finding) => finding.objectIds),
      )
    : null;
  const byDiscipline = new Map<string, string[]>();
  for (const item of installables(doc).values()) {
    if (unassigned !== null && !unassigned.has(item.id)) continue;
    const key = disciplineOf(item.kind);
    byDiscipline.set(key, [...(byDiscipline.get(key) ?? []), item.id]);
  }
  return DISCIPLINES.flatMap((name) =>
    byDiscipline.has(name) ? [{ name, members: { objectIds: (byDiscipline.get(name) as string[]).sort() } }] : [],
  );
}

/**
 * @affects doc.systems.construction.packages (a cwa, a cwp and one iwp per group, appended); nothing else
 * @invariant ids are `<prefix>`, `<prefix>-CWP` and `<prefix>-<name>`; all-or-nothing: an id in use or twice, or no group, refuses before anything is made; space and system packages keep their dynamic membership (they follow the model), a discipline package lists the objects of the moment (objects added later are CWP_UNASSIGNED)
 * @failure no group / id in use / id clash between groups / reserved prefix / a generated id or name over the 512 character bound -> CWP_GENERATE_INVALID
 */
export const generateWorkPackages = defineCommand({
  name: NAME,
  description:
    'Generate the work packages of the model by a rule instead of by hand: by "space" (one IWP per space of kinds spaceKinds, default area and zone: the objects whose centroid is inside), by "system" (one IWP per pipe line and per HVAC system: its runs) or ' +
    'by "discipline" (one IWP per discipline - piping, hvac, electrical, structure, equipment - with the installable objects of the moment; only those in no IWP yet with onlyUnassigned, default true). ' +
    'A cwa `<prefix>` and a cwp `<prefix>-CWP` are made as the parents (withHierarchy false makes the IWPs roots). prefix is required (nothing is assumed): e.g. "U100". ' +
    'Space and system packages follow the model afterwards; check the partition with work_package_report (objects in two spaces are CWP_DOUBLE_ASSIGNED, objects in none CWP_UNASSIGNED). Returns data = { created [{ id, kind, parentId, members }] }; affected = the ids made.',
  params: z.object({
    by: z.enum(GROUPS).describe('The rule: space, system or discipline.'),
    prefix: z.string().min(1).max(64).describe('Id prefix of the generated packages, e.g. "U100" (required).'),
    spaceKinds: z
      .array(z.string())
      .max(20)
      .optional()
      .describe('by space: the space kinds that become packages. Default ["area", "zone"].'),
    onlyUnassigned: z.boolean().optional().describe('by discipline: only objects that are in no IWP yet. Default true.'),
    withHierarchy: z.boolean().optional().describe('Make the cwa and cwp parents (default true); false makes the IWPs roots.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (message: string, ids: readonly string[] = []): CommandResult =>
      refuseConstruction(doc, NAME, 'CWP_GENERATE_INVALID', message, ids, ['prefix']);
    const prefix = slug(params.prefix);
    if (RESERVED_IDS.has(prefix) || prefix.length > MAX_ID_LENGTH - 80) return fail(`"${params.prefix}" cannot be a prefix`);
    const groups = groupsOf(doc, params.by, params.spaceKinds ?? ['area', 'zone'], params.onlyUnassigned !== false);
    if (groups.length === 0) return fail(`there is nothing to group by ${params.by}`);
    if (groups.length > MAX_GROUPS) return fail(`${groups.length} groups exceed the limit of ${MAX_GROUPS}`);
    const hierarchy = params.withHierarchy !== false;
    const slice = getConstruction(doc);
    const iwpId = (group: Group): string => `${prefix}-${slug(group.name)}`;
    const planned: WorkPackage[] = [
      ...(hierarchy
        ? ([
            { id: prefix, kind: 'cwa', name: `${prefix} work area`, members: {} },
            { id: `${prefix}-CWP`, kind: 'cwp', parentId: prefix, members: {} },
          ] as const)
        : []),
      ...groups.map(
        (group): WorkPackage => ({
          id: iwpId(group),
          kind: 'iwp',
          name: group.name,
          ...(hierarchy ? { parentId: `${prefix}-CWP` } : {}),
          members: group.members,
        }),
      ),
    ];
    const tooLong = planned.filter((pkg) => pkg.id.length > MAX_ID_LENGTH || (pkg.name ?? '').length > MAX_ID_LENGTH);
    if (tooLong.length > 0)
      return fail(
        `the generated id or name of ${tooLong
          .slice(0, 3)
          .map((pkg) => pkg.id.slice(0, 40))
          .join(', ')} exceeds ${MAX_ID_LENGTH} characters (a saved file would not load): shorten the space / system names`,
      );
    const ids = planned.map((pkg) => pkg.id);
    const used = ids.filter((id) => packageOf(slice, id) !== undefined);
    if (used.length > 0) return fail(`package(s) ${used.join(', ')} exist: choose another prefix`, used);
    const twice = ids.filter((id, index) => ids.indexOf(id) !== index);
    if (twice.length > 0)
      return fail(`the names of ${[...new Set(twice)].join(', ')} give the same id: rename the spaces / systems`, [...new Set(twice)]);
    const packages = { ...slice.packages, ...Object.fromEntries(planned.map((pkg) => [pkg.id, pkg])) };
    return {
      document: withConstruction(doc, { ...slice, packages, order: [...slice.order, ...ids] }),
      summary: `${NAME}: ${groups.length} IWP(s) by ${params.by} under ${hierarchy ? `${prefix} / ${prefix}-CWP` : 'no parent'}: ${ids.join(', ')}.`,
      affected: ids,
      data: { created: planned.map((pkg) => ({ id: pkg.id, kind: pkg.kind, parentId: pkg.parentId ?? null, members: pkg.members })) },
    };
  },
});
