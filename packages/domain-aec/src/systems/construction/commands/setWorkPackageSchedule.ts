import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { getConstruction, packageOf, scheduleProblem, withConstruction, type WorkPackage } from '../model';

const NAME = 'set_work_package_schedule';

/**
 * @affects doc.systems.construction.packages[packageId].plannedStart / plannedEnd
 * @invariant the progress is never stored: work_package_report derives it from the object status; a repeat changes nothing and affects nothing
 * @failure unknown package -> CWP_UNKNOWN; dates not a schedule -> CWP_SCHEDULE_INVALID
 */
export const setWorkPackageSchedule = defineCommand({
  name: NAME,
  description:
    'Set (or with clear true, remove) the planned dates of a work package: plannedStart and plannedEnd, calendar dates yyyy-mm-dd, the end not before the start. ' +
    'The percentage complete is not set here: work_package_report derives it from the status of the package objects (approved / objects, set_object_status), and judges lateness against its asOf date. ' +
    'Returns data = { packageId, plannedStart, plannedEnd }; affected = [packageId] ([] when nothing changed).',
  params: z.object({
    packageId: z.string().min(1).describe('Package id (define_work_package).'),
    plannedStart: z.string().optional().describe('Planned start yyyy-mm-dd (with plannedEnd).'),
    plannedEnd: z.string().optional().describe('Planned end yyyy-mm-dd, not before the start.'),
    clear: z.boolean().optional().describe('true removes both dates (give no date then).'),
  }),
  run: (doc, params): CommandResult => {
    const slice = getConstruction(doc);
    const pkg = packageOf(slice, params.packageId);
    if (pkg === undefined)
      return refuseConstruction(doc, NAME, 'CWP_UNKNOWN', `no package "${params.packageId}"`, [params.packageId], ['packageId']);
    const clearing = params.clear === true;
    const problem = clearing
      ? params.plannedStart !== undefined || params.plannedEnd !== undefined
        ? 'clear true takes no dates'
        : null
      : (scheduleProblem(params.plannedStart, params.plannedEnd) ??
        (params.plannedStart === undefined ? 'give plannedStart and plannedEnd, or clear true' : null));
    if (problem !== null) return refuseConstruction(doc, NAME, 'CWP_SCHEDULE_INVALID', problem, [pkg.id], ['plannedStart']);
    const { plannedStart: oldStart, plannedEnd: oldEnd, ...rest } = pkg;
    void [oldStart, oldEnd];
    const edited: WorkPackage = clearing
      ? rest
      : { ...rest, plannedStart: params.plannedStart as string, plannedEnd: params.plannedEnd as string };
    const data = { packageId: pkg.id, plannedStart: edited.plannedStart ?? null, plannedEnd: edited.plannedEnd ?? null };
    if (pkg.plannedStart === edited.plannedStart && pkg.plannedEnd === edited.plannedEnd)
      return { document: doc, summary: `${NAME}: ${pkg.id} already has this schedule; nothing changed.`, affected: [], data };
    return {
      document: withConstruction(doc, { ...slice, packages: { ...slice.packages, [pkg.id]: edited } }),
      summary: `${NAME}: ${pkg.id} ${clearing ? 'schedule cleared' : `planned ${edited.plannedStart} .. ${edited.plannedEnd}`}.`,
      affected: [pkg.id],
      data,
    };
  },
});
