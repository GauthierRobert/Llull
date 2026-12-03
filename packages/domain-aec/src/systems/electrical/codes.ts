/** Stable refusal codes of the electrical commands (systems 02 ELC §4) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  ELC_SPEC_INVALID:
    'Fix the spec fields named in paths: id, types, widthsMm / conduitSizes for the types, loadingDepthMm, bend radii > 0, fillLimit in (0, 1] with fillLimitSource.',
  ELC_SPEC_UNKNOWN: 'Import the spec first (import_containment_spec) and pass its id.',
  ELC_NO_FITTING:
    'Add horizontalBendRadiusMm / verticalBendRadiusMm (or a conduit size bendRadiusMm) and the "bend" fitting to the spec (reducer, tee, cross likewise), or route without a turn. A run turns only inside itself: continue it with route_containment from { run, end, legs } so the spec bend is placed; runs may meet collinear, as a tee (3 ends) or a cross (4).',
  ELC_ROUTE_INVALID:
    'Give a start point, legs with a direction (+X.. or a vector) and a length > 0, a type and size the spec lists, and one class per partition (barriers + 1).',
  ELC_PORT_MISMATCH:
    'Start from a cableway (tray / ladder / basket / trunking) or conduit service port of the equipment (add_equipment_port) and leave along its direction; a run ending on a port (to) must end exactly on its position.',
  ELC_TIERS_UNSUPPORTED: 'Tiers are offset along +Z: route tiered runs with horizontal legs only.',
  ELC_CONVERT_NO_SIZE: 'The legacy tray width is not a width of the spec: add it to widthsMm of the spec or pick another spec.',
  ELC_CABLE_END_UNKNOWN: 'Name existing equipment (its mark) or give an explicit point [x, y, z].',
  ELC_CABLE_DATA_MISSING: 'Give odMm > 0, bendFactor > 0 and a segregation class; no value is defaulted.',
  ELC_CABLE_DUPLICATE: 'Cable tags are unique: choose another tag.',
  ELC_UNROUTABLE: 'See detail.reason: add containment of the cable class near the end named, or change its segregation class.',
  ELC_UNKNOWN_CABLE: 'Pass tags or ids of existing cables (cable_schedule lists them).',
  ELC_FRAME_UNSUPPORTED:
    'Pass frame "world", an axis-aligned frame (rotation a multiple of 90 degrees, map scale 1; not an alignment) or clear the active frame with set_active_coordinate_system; a ship label needs a ship frame.',
  ELC_UNITS_UNSUPPORTED: 'Electrical containment works in a mm document: set_units mm.',
  ELC_MARKER_INVALID:
    'Give atEnds true, an intervalMm of at least 100 mm, or atTrayEntries true so at least one kind of marker is placed; the markers of the document stay below 200 000 (a longer interval, fewer cables, or remove_cable_markers before re-routing).',
  ELC_CABLE_UNROUTED: 'Route the cables first: route_cables { cableIds | all }.',
  ELC_REFERENCE_INVALID:
    'Give a CSV whose first line holds a tag column (cable tag / instrument tag) and the attribute columns of the export; tags must be unique and non-empty.',
  ELC_REFERENCE_MISSING: 'Import the external export first: import_electrical_reference { kind, csv }.',
  ELC_INSTRUMENT_INVALID:
    'Give tag; equipment / line / cable must exist (equipment mark, line number, cable tag); cable needs side from | to and that cable end must be on the instrument equipment.',
  ELC_INSTRUMENT_DUPLICATE: 'Instrument tags are unique: choose another tag.',
  ELC_RELATIVE_INVALID:
    'A relative start point needs relativeTo with exactly one of object (mark / element id), port (port id), gridPoint or previous, and an offset of 2-3 finite numbers; alignment frames cannot carry offsets.',
  ELC_IMPORT_INVALID: 'Give rows (array of cable objects) or csv text with a header line: tag, odMm, bendFactor, segregation, from, to.',
};

export const refuse = tableRejection(REMEDIATION);
