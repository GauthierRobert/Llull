/** Stable `DAT_*` codes of the plant data plugin with their one-line fixes (plant 08 DAT, TECHNICAL_SPEC §7). */

import { tableRejection } from '@core/commands/noop';

export type FindingSeverity = 'fail' | 'warn' | 'info';

export interface DataFinding {
  readonly code: string;
  readonly severity: FindingSeverity;
  readonly ids: readonly string[];
  readonly paths: readonly string[];
  readonly message: string;
  readonly remediation: string;
}

const REMEDIATION: Readonly<Record<string, string>> = {
  DAT_PARAM_INVALID: 'Fix the parameter named in paths.',
  DAT_FILTER_INVALID:
    'A simple filter has conditions (field, op, value), an asking one has asks (param, field, op) and optional conditions, a compound one has operator and filterIds (not: one, and / or: at least two, no cycle, at most 16 deep); fields are class properties or class, kind, tag, hierarchy, system, space, discipline.',
  DAT_FILTER_UNKNOWN: 'Define the filter first (define_object_filter) and pass its id.',
  DAT_FILTER_EXISTS: 'Pick another id, or pass replace true to overwrite the filter.',
  DAT_FILTER_IN_USE: 'Delete or change the compound filters and select sets that use it first (the message names them).',
  DAT_FILTER_ARG_MISSING: 'Give args for every ask of the filter (the message names the parameter).',
  DAT_FILTER_ARG_INVALID: 'args must answer exactly the asks of the filter, each with a value the operator accepts.',
  DAT_FILTER_UNSOUND: 'The stored filters contain a cycle or nest too deep: fix them with define_object_filter replace true.',
  DAT_SELECT_SET_INVALID: 'Give name and exactly one of objects (plant object ids or tags) or filter (an id, with args when it asks).',
  DAT_SELECT_SET_UNKNOWN: 'Define the select set first (define_select_set) and pass its id.',
  DAT_SELECT_SET_EXISTS: 'Pick another id, or pass replace true to overwrite the select set.',
  DAT_STATUS_TRANSITION:
    'Move one step forward: in_work, issued_for_review, issued_for_approval, issued_for_construction, as_built (a new revision may start at in_work or issued_for_review); superseded is set by a newer revision, never by hand.',
  DAT_HUMAN_GATE:
    'issued_for_approval, issued_for_construction and as_built are human acts: ask the qualified reviewer to sign in the desktop app and pass the signature object (with a nonce) as confirmation.',
  DAT_CHECK_FAILED: 'Fix the failing findings of check_plant_data (same scope) and issue again; the signature was not spent.',
  DAT_HANDOVER_MAPPING_MISSING:
    'Add externalIds { scheme: "cfihos", id } to the class (define_plant_class on a project class), or leave requireMapping off to export the rows with an empty class id.',
  DAT_HIERARCHY_INVALID:
    'Give parent as the code (or S1/P1/U10 path) of an existing node of a higher kind (site > plant > area > unit > system); only a site has no parent.',
  DAT_HIERARCHY_DUPLICATE_CODE: 'Rename one of the two nodes: codes are unique among the children of one parent.',
  DAT_HIERARCHY_UNKNOWN: 'Call define_plant_hierarchy first, then pass the node code, its S1/P1/U10 path or its id.',
  DAT_CLASS_EXISTS: 'Choose another class name, or subclass the existing class (parent).',
  DAT_CLASS_UNKNOWN: 'List the classes with plant_data_table (data.classes) or load the library with load_plant_class_library.',
  DAT_CLASS_ABSTRACT: 'Assign a concrete subclass (plant_data_table lists them), or define one with parent = this class.',
  DAT_CLASS_PARENT_UNKNOWN: 'Define or load the parent class first.',
  DAT_CLASS_CYCLE: 'A class cannot inherit from itself: pick another parent.',
  DAT_LIBRARY_CLASS_LOCKED: 'A library class is read-only: define a subclass with parent = this class.',
  DAT_LIBRARY_UNKNOWN: 'Use library "llull-default-process".',
  DAT_PROPERTY_DEFINITION_INVALID:
    'Names are identifiers without spaces; a physical type needs one of its units; an enum needs enumValues; a subclass may only tighten an inherited property (required, a narrower enum, a default), never change its type or unit.',
  DAT_IFC_MAPPING_INVALID: 'Use an IFC entity and PredefinedType of the IFC4X3_ADD2 schema, or USERDEFINED with objectType.',
  DAT_TAG_FORMAT_INVALID:
    'A format is literal text and {field} / {field:width} parts ({{ and }} write braces); fields are classCode, hierarchy.<kind>.<property>, or an identifier.',
  DAT_TAG_FORMAT: 'Omit tag and give tagFields (the generated tag is always valid), or type a tag that matches the class format.',
  DAT_TAG_FIELD_MISSING: 'Add the field to tagFields or properties, or define the hierarchy property / class code it reads.',
  DAT_TAG_DUPLICATE: 'Pass nextSequence: true, or use the free tag named in the message.',
  DAT_TAG_CASE_COLLISION: 'Rename one of the tags: tags are compared case-sensitively but a case-only difference is almost always a typo.',
  DAT_TAG_MODEL_MISMATCH:
    'The model object still carries another tag (renamed after tagging): re-run set_plant_properties on a tag-driving property, or rename the model object back.',
  DAT_DIRECT_RENAME:
    'Change the tag through plant data (set_plant_properties on a tag-driving property, set_tag_format with retag), or unassign_plant_object first to rename the equipment freely.',
  DAT_TARGET_UNKNOWN: 'Pass an element id (building_schedule), a routed line id (piping_takeoff), { provider, id } or "reserved".',
  DAT_TARGET_ALREADY_TAGGED: 'Call unassign_plant_object on the existing object first.',
  DAT_TARGET_TAG_READONLY:
    'This provider cannot rename its object: omit tag so the existing model tag is adopted, or rename the object with its own command first.',
  DAT_OBJECT_UNKNOWN:
    'List the objects with plant_data_table (id and tag columns); a tag shared by several scopes must be given as the id.',
  DAT_PROPERTY_UNKNOWN: 'The class does not define the property: plant_data_table columns lists them, or subclass the class and add it.',
  DAT_PROPERTY_READONLY: 'The value is derived (tag, geometry, hierarchy): change its source instead.',
  DAT_PROPERTY_TYPE:
    'Send a value of the property type (number for physical types, one of enumValues for an enum, text matching the pattern).',
  DAT_PROPERTY_UNIT: 'Send { value, unit } with a unit of the same family as the property (a gauge pressure never converts to absolute).',
  DAT_REQUIRED_PROPERTY_MISSING: 'Send the value with set_plant_properties.',
  DAT_LINE_END_UNRESOLVED:
    'Tag the object the line ends at, or name the end BL-... / TI-... (settings.batteryLimitPattern) when it leaves the unit.',
  DAT_OPEN_PORT:
    'Name the end (from / to = an equipment tag, a nozzle <tag>:<mark> or a BL-... battery limit) or attach the pipe end to a nozzle, tie-in or run.',
  DAT_INFERRED_NOZZLE: 'Model the nozzle on the equipment (03 EQP add_nozzle) so the nozzle schedule and the IFC ports carry real data.',
  DAT_NOZZLE_RATING_CLASS:
    'Use a spec whose flange class equals the nozzle rating, or re-rate the nozzle on the equipment (03 EQP): the flange pair must be one class.',
  DAT_NOZZLE_RATING_LOW:
    'Raise the nozzle class (and the line spec), or lower the line design pressure / temperature: the rating at the design temperature is below the design pressure.',
  DAT_NOZZLE_RATING_UNCHECKED:
    'Give the line designTempC and designPressureBarG (update_pipeline), a CL<class> nozzle rating and a rating table for the spec material group, then check again.',
  DAT_IFC_SCOPE_OMITTED:
    'Expected for a scoped export_ifc: classify the omitted elements (assign_plant_object) into the scope node, or export the whole document or a higher node.',
  DAT_LINE_SIZE_MISMATCH: 'Make the line nominalSize equal to the DN of its pipe, or re-size the pipe.',
  DAT_OBJECT_ORPHAN:
    'unassign_plant_object removes it; or model the element again and assign_plant_object it with the same tag (class and fields): the orphan is re-bound to the new element.',
  DAT_UNCLASSIFIED_ELEMENT: 'Classify the element with assign_plant_object.',
  DAT_OUTSIDE_HIERARCHY: 'Re-assign the object to an existing hierarchy node (the file was edited by hand).',
  DAT_VALUE_UNVERIFIED: 'Verify the value against its source and send it again with set_plant_properties without the unverified flag.',
  DAT_RESERVED_TAG_UNMODELLED: 'Nothing to fix: the tag is held for a future object; assign it to a model object when it exists.',
  DAT_COLUMN_UNKNOWN: 'plant_data_table (without columns) returns the column names of the class.',
  DAT_IMPORT_FORMAT:
    'Send an .xlsx written by export_plant_data (or a .csv) within the limits, with the headers in row 1 and each header used once; name the sheet with sheet.',
  DAT_IMPORT_KEY_MISSING: 'Keep the ObjectId (or Tag) column of the export, and give every row its key.',
  DAT_IMPORT_UNKNOWN_OBJECT:
    'Take the key from a fresh export_plant_data (ObjectId) or plant_data_table; new objects are made with assign_plant_object, not by import.',
  DAT_IMPORT_UNKNOWN_COLUMN:
    'Use the column headers of export_plant_data ("DisplayName (unit)"); an unknown column is ignored, a property the class lacks is not set.',
  DAT_IMPORT_READONLY_COLUMN:
    'Restore the cell: Tag, Class, Hierarchy and read-only properties are derived. Change the tag through its format fields (set_plant_properties, set_tag_format).',
  DAT_IMPORT_TYPE:
    'Enter a value of the property type (a number for pressures, one of the enum values, text matching the pattern) or clear the cell.',
  DAT_IMPORT_FORMULA: 'Replace the formula by its value (copy, paste values) and save the file again: formulas are never evaluated.',
  DAT_IMPORT_DUPLICATE_ROW: 'List each object once in the sheet.',
  DAT_IMPORT_STALE: 'Export the sheet again if the plant objects changed after it was exported, or check the preview before apply.',
  DAT_RENUMBER_RANGE: 'Widen the sequence field of the tag format (set_tag_format) or start lower / use a smaller step.',
  DAT_IFC_PARSE:
    'Send the text of an ISO 10303-21 IFC file (IFC2X3, IFC4 or IFC4X3_ADD2): the header must name FILE_SCHEMA and the DATA section must be well formed.',
  DAT_IDS_PARSE: 'Send an IDS 1.0 document (XML with <ids> and <specifications>).',
  DAT_IDS_UNSUPPORTED_FACET:
    'This checker supports the entity, attribute, property, classification and partOf facets with simple values, patterns, enumerations and bounds.',
  DAT_SELECT_LIST_INVALID:
    'Give an id (letter, then letters / digits / _), at most 5000 entries with a non-empty code of at most 120 characters, codes unique; flags A / M / D only with mode bulkload.',
  DAT_SELECT_ROW_REJECTED:
    'Fix the rows named in paths (A on an existing code, M or D on a missing one) or send onRejected skip to apply the valid rows.',
  DAT_SELECT_IN_USE:
    'Reassign the plant objects listed in ids to another code (set_plant_properties) before removing the code, or keep the code.',
  DAT_SELECT_LIST_UNKNOWN: 'Import the list first with import_select_list, or fix the selectList id of the property.',
  DAT_REPORT_KIND_UNAVAILABLE:
    'Use line_list, equipment_list, nozzle_schedule, valve_list, instrument_index, mto or tag_register; kind custom needs a definition (save_report_definition).',
};

export const refuseDat = tableRejection(REMEDIATION);

/** A finding with its table remediation. */
export function datFinding(
  code: string,
  severity: FindingSeverity,
  message: string,
  ids: readonly string[] = [],
  paths: readonly string[] = [],
): DataFinding {
  return { code, severity, ids, paths, message, remediation: REMEDIATION[code] ?? 'see the command description' };
}
