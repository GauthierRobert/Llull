/** Stable refusal codes of the copy / mirror commands with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  CPY_OBJECT_UNKNOWN:
    'Name existing objects by id or tag: equipment, routed lines (line number) and runs, supports, members, trays, spaces, provisions ...; object_relationships lists what an object is connected to.',
  CPY_OBJECT_AMBIGUOUS: 'The name belongs to several objects: pass the id.',
  CPY_NOTHING_TO_COPY: 'The set is empty: give at least one object id.',
  CPY_PLANE_INVALID: 'Give plane.normal as a non-zero vector of finite numbers and plane.point as [x, y, z].',
  CPY_TRANSFORM_INVALID: 'Give finite numbers: offset [dx, dy, dz?], rotationDeg, rotationCentre [x, y].',
  CPY_TAG_INVALID:
    'A tagMap value must be unused and (for equipment) have no whitespace and no ":"; tagMap keys must name objects of the set.',
  CPY_COPY_FAILED:
    'The summary names the object that cannot be created in the copy (a run that does not derive, a spec without the row, a tag in use): fix that or leave it out of the set.',
  CPY_SET_TOO_LARGE:
    'Copy a smaller part: the closed set (with the runs, supports and records that come along) may hold at most 5000 objects.',
  CPY_NOTHING_COPIED:
    'Every object was skipped or could not be mirrored (data.skipped and data.notMirrored say why): choose another set or set fallback to rotate / copy.',
  CPY_LINK_INVALID:
    'Linked copies follow equipment, routed runs and supports: give a set that contains some of them (a trapeze, space or member is copied once).',
  CPY_LINK_UNKNOWN: 'Name a replica (data.links of a linked copy) or its tag.',
  CPY_PACKAGE_INVALID: 'Send the package that export_plant_set wrote, unchanged (schema llull-plant-set/1).',
  CPY_PACKAGE_MISSING: 'The target document lacks what the package needs (a pipe spec, a level): import it first (see the summary).',
};

export const refuseCopy = tableRejection(REMEDIATION);
