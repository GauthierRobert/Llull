/** Stable codes of the work-package commands and the report (S3P-M11, FR-S3P-42) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

export const CONSTRUCTION_REMEDIATION: Readonly<Record<string, string>> = {
  CWP_ID_INVALID: 'Give a non-empty id of at most 512 characters that is not __proto__, constructor or prototype.',
  CWP_ID_DUPLICATE: 'Package ids are unique: pick another id, or change the package with assign_work_package.',
  CWP_SCHEDULE_INVALID: 'Give plannedStart and plannedEnd together as calendar dates yyyy-mm-dd with the end not before the start.',
  CWP_GENERATE_INVALID:
    'Give by space | system | discipline; generated ids must not exist yet (change prefix) and there must be something to group.',
  CWP_LATE: 'Report the objects of the package installed (set_installation_progress) or move its dates (set_work_package_schedule).',
  CWP_PROGRESS_INVALID: 'Give exactly one of objectIds (installable ids) or packageId, and installed true or false.',
  CWP_UNKNOWN: 'Pass the id of a package made by define_work_package (work_package_report lists them).',
  CWP_PARENT_INVALID:
    'A cwa is a root; a cwp hangs under a cwa; an ewp or an iwp hangs under a cwp (the parent is optional). Define the parent first and pass its id as parentId.',
  CWP_SPACE_UNKNOWN: 'Pass the id or name of a space made by define_space.',
  CWP_SYSTEM_UNKNOWN: 'Pass the id or line number of a pipe line, or the id or name of an HVAC system.',
  CWP_SYSTEM_AMBIGUOUS: 'The name matches several systems: pass the id of the pipe line or HVAC system.',
  CWP_OBJECT_UNKNOWN:
    'Pass the id of an installable object: a building element, a pipe / duct / containment run or a cable (work_package_report data.installable lists them).',
  CWP_OBJECT_NOT_INSTALLABLE:
    'Only building elements of structural, equipment and service kinds, routed runs and cables are installed; name a system (systems) to take the runs of a pipe line or HVAC system.',
  CWP_HAS_CHILDREN: 'Delete or re-parent the child packages first.',
  CWP_MEMBERS_EMPTY: 'Give at least one space, system or object to add or remove.',
  CWP_UNASSIGNED: 'Put the object in exactly one IWP: assign_work_package { packageId, members { objectIds | spaceIds | systems } }.',
  CWP_DOUBLE_ASSIGNED: 'Take the object out of all but one IWP: assign_work_package { packageId, mode "remove", members }.',
  CWP_MEMBER_MISSING:
    'A member of the package no longer exists: remove it with assign_work_package { mode "remove" } or re-create the object.',
  CWP_QUANTITY_STALE:
    'The object cannot be measured now (a run that no longer derives, a duct not sized, a cable not routed): its quantities are left out; repair or route it (check_piping, size_ducts, route_cables), then report again.',
};

export const refuseConstruction = tableRejection(CONSTRUCTION_REMEDIATION);
