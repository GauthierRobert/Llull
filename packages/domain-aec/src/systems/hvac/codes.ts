/** Stable refusal codes of the HVAC commands (systems 01 HVC §4, gap 12 S3P-M4 §8) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  HVC_SPEC_INVALID:
    'Fix the spec fields named in paths: id, shapes with their size lists (roundSizesMm / rectWidthsMm + rectDepthsMm / flatOvalSizes), roughnessMm > 0, fittings rows { type, shape, radiusFactor?, lossCoefficient?, source? }, maxVelocityMs with maxVelocitySource.',
  HVC_SPEC_UNKNOWN: 'Import the spec first (import_hvac_spec or create_hvac_spec) and pass its id.',
  HVC_SYSTEM_INVALID:
    'Give a system id (letters, digits, . _ -), a type supply / return / exhaust / outdoor and, optionally, the air temperature and altitude.',
  HVC_SYSTEM_UNKNOWN: 'Create the system (create_hvac_system) or route a duct with its systemId first.',
  HVC_NO_FITTING:
    'The spec lacks the fitting this needs: add an elbow / elbow90 / elbow45 row (turns), a tee or takeoff row (branches, side terminals) or a transition row for the duct shape, or route without it.',
  HVC_PORT_MISMATCH:
    'Start from an HVAC service port (add_equipment_port discipline "hvac") and leave along its direction; a run ending on a port must end exactly on its position.',
  HVC_SIZE_NOT_IN_SPEC:
    'Use a size from the spec lists (roundSizesMm, rectWidthsMm x rectDepthsMm, flatOvalSizes) or add the size to the spec.',
  HVC_ROUTE_INVALID:
    'Give a start (port, point or run + atMm), legs with a direction (+X.. or a vector) and a length > 0 longer than the elbow tangents, a shape the spec lists, and a system.',
  HVC_COVERING_INVALID:
    'A run covering is a row of its spec: add { id, kind "insulation" | "lining", material, thicknessMm, source } to spec.coverings (import_hvac_spec replace: true) and pass its id; a lining must leave a free section (thickness x 2 < the smallest duct dimension).',
  HVC_RELATIVE_INVALID:
    'A relative start point needs relativeTo with exactly one of object (mark / element id), port (port id), gridPoint or previous, and an offset of 2-3 finite numbers; alignment frames cannot carry offsets.',
  HVC_SPLIT_INVALID:
    'Give atMm inside the run (0 < atMm < its length) on a straight stretch: not on a corner or within the tangents of an elbow; both halves must still derive.',
  HVC_SPLIT_BLOCKED: 'Cut elsewhere: not inside a component, and not exactly where a branch run or terminal sits.',
  HVC_SPACE_DATA_MISSING:
    'Name existing spaces (define_space) or rooms (add_room) with a floor area and height, and give every input of the basis explicitly (the description lists them per basis); nothing is defaulted.',
  HVC_AIRFLOW_INVALID:
    'Give positive rates / loads (people and rates may be 0 but the flow must be > 0), assign: true only with a systemId, and shares only for terminals of that system serving the space (all of them, weights > 0).',
  HVC_FAN_INVALID:
    'Give a curve of at least 3 points { flowM3s, pressurePa } with flow strictly increasing and pressure not increasing, a power curve of the same flows (watts) or an efficiency in (0, 1], not both, and speedRatio > 0.',
  HVC_PATH_INCOMPLETE:
    'The fan point needs the index path drop: size every run (size_ducts) and give every loss (coefficients, terminal pressureDropPa); hvac_pressure_drop lists the missing ones.',
  HVC_FAN_NO_POINT:
    'The fan and system curves do not cross inside the fan table: extend the curve to the free-delivery flow, or reduce the system resistance / speed ratio.',
  HVC_RUN_UNKNOWN: 'Pass the id of an existing duct run (route_duct returns it).',
  HVC_POSITION_INVALID: 'Give at = { leg, distance } on the run (0 <= distance <= leg length) clear of elbows, or port "end".',
  HVC_LOSS_INVALID:
    'Give the loss as lossCoefficient (C x velocity pressure, with source) or ratedPressureDropPa at ratedFlowM3s; never both.',
  HVC_NO_FLOW: 'Add air terminals with a design flow (add_air_terminal) to the system before sizing.',
  HVC_LOOP: 'Duct networks are trees: a run cannot branch from itself or from a run downstream of it.',
  HVC_SIZING_INVALID:
    'equal_friction needs targetPaPerM > 0, velocity maxVelocityMs > 0, transport_velocity minVelocityMs > 0 (values from the design basis or the project).',
  HVC_FRAME_UNSUPPORTED:
    'Pass frame "world", an axis-aligned frame (rotation a multiple of 90 degrees, map scale 1; not an alignment) or clear the active frame with set_active_coordinate_system; a ship label needs a ship frame.',
  HVC_UNITS_UNSUPPORTED: 'HVAC works in a mm document: set_units mm.',
  PRT_EQUIPMENT_UNKNOWN: 'Name existing equipment by its mark (or element id): add_equipment / add_vessel first.',
  PRT_DUPLICATE: 'Port marks are unique per equipment (nozzles included): choose another mark.',
  PRT_INVALID:
    'Give location { position [x, y, z] in the equipment frame, direction non-zero } and, for HVAC, a section (round diameterMm or rect widthMm + depthMm).',
  PRT_USE_NOZZLE: 'Piping connections are nozzles: use add_nozzle (dn, rating, facing) instead.',
};

export const refuse = tableRejection(REMEDIATION);
