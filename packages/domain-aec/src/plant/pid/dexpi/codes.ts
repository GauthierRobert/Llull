/** Stable `DEXPI_*` and `PID_*` codes of the P&ID plugin with their one-line fixes (plant 04 PID, TECHNICAL_SPEC §7). */

import { tableRejection } from '@core/commands/noop';

export const DEXPI_REMEDIATION: Readonly<Record<string, string>> = {
  DEXPI_PARSE_ERROR:
    'Fix or re-export the file: it must be well-formed UTF-8 XML without a DOCTYPE, at most 50 MB; the position is in paths ("line N, column M").',
  DEXPI_VERSION_UNSUPPORTED:
    'Export DEXPI 1.3 (Proteus 4.1.x, root PlantModel) or DEXPI 2.x (root Model importing .../models/2.x.y/Plant.xml) from the source tool; 1.2 and 1.4 are not read.',
  DEXPI_SHEET_SIZE:
    'Make the border of the 2.0 diagram one of the standard sheets (A4 297x210 ... A0 1189x841 mm); otherwise positions may be mirrored about the wrong height.',
  DEXPI_SCHEMA_VIOLATION:
    'The 2.0 file breaks a rule of DEXPI_XML_Schema.xsd (the position is in paths); the data that could be read was imported. Fix the exporter of the source tool.',
  DEXPI_DANGLING_REFERENCE: 'Check the source file: the name of the missing object is in the message; the end was imported as a free end.',
  DEXPI_UNMAPPED_CLASS: 'Nothing to fix if the class is intended: the item was imported as Custom with its class kept in passthrough.',
  DEXPI_GRAPHICS_DROPPED: 'Nothing to fix: the data is intact; the drawing is simplified (symbols come from the llull library).',
  DEXPI_ATTRIBUTE_UNIT: 'Check the unit in the source file; the value was kept as text flagged unverified.',
  DEXPI_EXPORT_ITEM_SKIPPED:
    'Check the items named: each needs a piping segment on its sheet (components, off-page connectors, flow arrows) or an instrument (signal generating functions); the rest of the file is complete.',
  PID_EXPORT_TOO_LARGE: 'Export fewer sheets at a time (DEXPI: sheets=[...], limit 50 million characters; SVG: limit 30 million).',
  PID_CLASS_SUBEQUIPMENT:
    'Pass a top-level DEXPI equipment class (Vessel, PressureVessel, Tank, Silo, Centrifuge, FilteringCentrifuge, Boiler, SteamTurbine, Separator ...): Chamber, Impeller, Displacer, TubeBundle and ColumnPackingsArrangement exist only inside another equipment.',
  PID_CLASS_UNKNOWN: 'List the classes the library knows (the close names are in the message) and pass one of them.',
  PID_ITEM_NOT_FOUND: 'Pass an item id, a tag or a ; pid_report kind=connectivity lists what exists.',
  PID_ITEM_KIND: 'Pass an item of the kind the message names (a valve for an actuating system, a line or a segment for a flow).',
  PID_TAG_DUPLICATE: 'Pick a new loop or sequence number: the tag is unique in the document.',
  PID_TAG_FORMAT: 'Give a tag of 1 to 64 characters that fits the project tag format, or {category, functions, loop} for an instrument.',
  PID_NOZZLE_OCCUPIED: 'A nozzle takes one line: branch from the line instead ({line, at}).',
  PID_LINE_ENDPOINT_INVALID:
    'An end is {tag, nozzle}, {line, at}, {opc}, or {free: [x, y]}; a signal joins instruments and actuating systems.',
  PID_LINE_NUMBER_DUPLICATE: 'Choose another line number or renumber_pid_lines.',
  PID_POINT_OFF_LINE: 'Pick a point within 5 mm of the line and at least 5 mm from a bend or from the end of its straight run.',
  PID_PARAM_INVALID: 'Fix the parameter combination the message names.',
  PID_ACTUATOR_EXISTS: 'A valve has one actuating system: delete_pid_item the existing one first.',
  PID_LINE_NUMBER_FORMAT: 'Use tokens {dn} {fluid} {seq} {class} {area} {unit} only, and set the line fields they need.',
  PID_LINK_DUPLICATE:
    'The pair already exists, or the 3D element is linked to another P&ID item: link_pid_item that item with element null first.',
  PID_LINK_NOT_FOUND: 'Nothing to clear: the P&ID item has no explicit link (check_pid_3d lists what is matched).',
  PID_SHEET_DUPLICATE: 'Choose another sheet number (omit `sheet` to take the next free PID-nnn).',
  PID_HUMAN_GATE:
    'Ask the owner or reviewer to confirm in the desktop app: a signature over this act, produced there (with a nonce field), is the only thing that clears it.',
  PID_FINDING_NOT_FOUND: 'Run check_pid with includeAccepted and pass the findingKey of one of its findings, exactly as printed.',
  PID_CHECK_FAILED:
    'Fix the errors check_pid reports for the sheet (remediation per finding), or have a human accept each with accept_pid_finding, then issue again.',
  PID_STATUS_TRANSITION:
    'A sheet moves one step forward at a time (draft, issued_for_review, issued_for_hazop, issued_for_construction) or back to draft; give the next status.',
  PID_SYMBOL_INVALID:
    'Fix the graphics the message names: at most 64 shapes, 200 points per line, coordinates within +/-1000 mm, finite numbers, text of 1 to 24 plain characters, entities of kind polyline / rectangle / circle / arc / text drawn in the XY plane.',
  PID_SYMBOL_NOT_FOUND: 'The class has no project symbol: list_pid_symbols shows the symbols with source "project".',
  PID_SHEET_NOT_FOUND: 'List the sheets with pid_report kind=counts or import a P&ID with import_dexpi first.',
};

export const refusePid = tableRejection(DEXPI_REMEDIATION);

export type DexpiSeverity = 'warning' | 'info';

/** A finding of an import: stable code, where (`paths`), and its fix. */
export interface DexpiIssue {
  readonly code: string;
  readonly severity: DexpiSeverity;
  readonly message: string;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly remediation: string;
}

export function dexpiIssue(
  code: string,
  severity: DexpiSeverity,
  message: string,
  ids: readonly string[] = [],
  paths: readonly string[] = [],
): DexpiIssue {
  return { code, severity, message, ids, paths, remediation: DEXPI_REMEDIATION[code] ?? 'see the command description' };
}
