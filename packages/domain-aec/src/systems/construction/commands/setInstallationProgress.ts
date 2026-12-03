import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseConstruction } from '../codes';
import { installables } from '../installables';
import { MAX_ID_LENGTH, MAX_MEMBERS, getConstruction, packageOf, withConstruction } from '../model';
import { workPackageReport } from '../report';

const NAME = 'set_installation_progress';

/**
 * @affects doc.systems.construction.installed
 * @invariant construction progress (installed on site) is separate from the design status (set_object_status approved): work_package_report percentComplete = installed objects / objects of the package; an
 *   unchanged request changes nothing and affects nothing
 * @failure neither or both of objectIds / packageId -> CWP_PROGRESS_INVALID; unknown package -> CWP_UNKNOWN; an id that is not an installable object -> CWP_OBJECT_UNKNOWN; more than 100000 installed objects -> CWP_PROGRESS_INVALID
 */
export const setInstallationProgress = defineCommand({
  name: NAME,
  description:
    'Report installable objects installed on site (installed true) or not (false): the construction progress that drives work_package_report percentComplete (installed objects / objects of the package). ' +
    'It is separate from the design approval status (set_object_status approved, counted as schedule.objectsApproved). Give either objectIds (installable ids: building elements, pipe / duct / containment runs, cables) ' +
    'or packageId (every object the package and the packages below it resolve to now). Ids of objects that no longer exist are dropped from the installed list. Returns data = { installed, objectIds, dropped }; affected = the object ids whose state changed plus the dropped ones ([] when nothing changed).',
  params: z.object({
    objectIds: z.array(z.string().min(1).max(MAX_ID_LENGTH)).min(1).max(MAX_MEMBERS).optional().describe('Installable object ids to set.'),
    packageId: z.string().min(1).optional().describe('A package id: all its objects (and those of the packages below it).'),
    installed: z.boolean().describe('true = installed on site, false = not installed.'),
  }),
  run: (doc, params): CommandResult => {
    if ((params.objectIds === undefined) === (params.packageId === undefined))
      return refuseConstruction(doc, NAME, 'CWP_PROGRESS_INVALID', 'give exactly one of objectIds or packageId', [], ['objectIds']);
    const slice = getConstruction(doc);
    const items = installables(doc);
    let targets: string[];
    if (params.packageId !== undefined) {
      if (packageOf(slice, params.packageId) === undefined)
        return refuseConstruction(doc, NAME, 'CWP_UNKNOWN', `no package "${params.packageId}"`, [params.packageId], ['packageId']);
      targets = [...(workPackageReport(doc, params.packageId).packages.find((row) => row.id === params.packageId)?.objectIds ?? [])];
    } else {
      const unknown = (params.objectIds ?? []).filter((id) => !items.has(id));
      if (unknown.length > 0)
        return refuseConstruction(
          doc,
          NAME,
          'CWP_OBJECT_UNKNOWN',
          `not an installable object: ${unknown.slice(0, 6).join(', ')}`,
          unknown,
          ['objectIds'],
        );
      targets = [...new Set(params.objectIds)];
    }
    const before = new Set(slice.installed ?? []);
    const after = new Set([...before].filter((id) => items.has(id)));
    const dropped = [...before].filter((id) => !after.has(id));
    for (const id of targets) {
      if (params.installed) after.add(id);
      else after.delete(id);
    }
    const changed = targets.filter((id) => before.has(id) !== after.has(id));
    const data = { installed: params.installed, objectIds: targets, dropped };
    if (after.size > MAX_MEMBERS)
      return refuseConstruction(doc, NAME, 'CWP_PROGRESS_INVALID', `more than ${MAX_MEMBERS} installed objects`, [], ['objectIds']);
    if (changed.length === 0 && dropped.length === 0)
      return {
        document: doc,
        summary: `${NAME}: ${targets.length} object(s) already ${params.installed ? 'installed' : 'not installed'}; nothing changed.`,
        affected: [],
        data,
      };
    const sorted = [...after].sort();
    const { installed: previous, ...rest } = slice;
    void previous;
    return {
      document: withConstruction(doc, sorted.length === 0 ? rest : { ...rest, installed: sorted }),
      summary: `${NAME}: ${changed.length} object(s) ${params.installed ? 'installed' : 'not installed'} (${changed.slice(0, 6).join(', ')}${changed.length > 6 ? ', ...' : ''}); ${sorted.length} installed in all${dropped.length === 0 ? '' : `; ${dropped.length} no longer installable object(s) dropped from the list`}.`,
      affected: [...changed, ...dropped],
      data,
    };
  },
});
