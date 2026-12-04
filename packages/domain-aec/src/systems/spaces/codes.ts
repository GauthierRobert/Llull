/** Stable refusal codes of the space commands (TR-S3P-08) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  SPC_UNITS_UNSUPPORTED: 'Spaces work in a mm document: set_units mm.',
  SPC_EMPTY_VOLUME:
    'Give a box with min < max on every axis, or a prism with a polygon of area > 0 (3+ non-self-crossing vertices) and zMax > zMin; sizes of an attached space must be > 0.',
  SPC_SHAPE_INVALID: 'Give exactly one of box { min, max } and prism { polygon, zMin, zMax }.',
  SPC_PARENT_UNKNOWN: 'Pass the id or name of an existing space (space_contents lists spaces by id), or omit parentId.',
  SPC_RELATIVE_INVALID:
    'A relative point needs relativeTo with exactly one of object (mark / element id), port (port id), gridPoint (a radial grid line x circle) or previous (an earlier point of the same list), and an offset of 2-3 finite numbers; alignment frames cannot carry offsets.',
  SPC_NAME_DUPLICATE: 'Space names are unique: choose another name.',
  SPC_HAZARD_MISSING:
    'A hazardous space needs hazard { zone 0|1|2, gasGroup IIA|IIB|IIC, tClass T1..T6 } (IEC 60079-10-1 gas) or { zone 20|21|22, dustGroup IIIA|IIIB|IIIC, maxSurfaceTempC } (IEC 60079-10-2 dust); other kinds take no hazard.',
  SPC_FRAME_UNSUPPORTED:
    'A box / prism cannot be given in an alignment frame (station / offset): pass frame "world", a coordinate system, ship frames or "map", or clear the active frame with set_active_coordinate_system.',
  SPC_FRAME_UNKNOWN:
    'Pass the id or name of a coordinate system, ship frames or "map" (list_coordinate_systems lists them; not an alignment frame), "world", or omit frame.',
  SPC_SPACE_UNKNOWN: 'Pass the id or name of a space made by define_space or attach_space.',
  SPC_OBJECT_UNKNOWN: 'Name existing equipment (its mark) or a building element id that has a plan location.',
  SPC_ATTACH_INVALID: 'Give either spaceId (an existing space) or kind + size [dx, dy, dz] for a new one, with objectId and offset.',
  SPC_HOST_MISSING: 'The object this space is attached to no longer exists: attach_space it to another object or delete_space it.',
  SPC_RATING_INVALID:
    'Give objectIds of equipment / building elements, category 1|2|3 and a gas pair (gasGroup IIA|IIB|IIC with tClass T1..T6) and / or a dust pair (dustGroup IIIA|IIIB|IIIC with maxSurfaceTempC).',
};

export const refuseSpaces = tableRejection(REMEDIATION);
