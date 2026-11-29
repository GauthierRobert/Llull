// Generic param form for ANY registry command: `paramsSchema` → fields; typed strings → the params passed to `dispatch`.
// Only input shapes are parsed here; meaning is validated by the command.

import type { ParamItemSpec, ParamSpec, ParamsSchema, ParamType } from '@core/commands/types';
import type { EntityId } from '@core/model/types';
import { parseNumber } from '@ui/numberText';

type FieldKind = 'number' | 'text' | 'enum' | 'boolean' | 'numberList' | 'textList' | 'json';

export interface FormField {
  name: string;
  kind: FieldKind;
  /** `entityId` -> "Entity id". */
  label: string;
  description: string;
  required: boolean;
  options: readonly string[];
  /** JSON fields: a value of the right shape taken from the schema (e.g. `[{"center":[0,0,0]}]`), shown as the placeholder. */
  example: string;
}

/** Raw text per field; '' = not provided. */
export type FormValues = Readonly<Record<string, string>>;

type ParseResult = { ok: true; params: Record<string, unknown> } | { ok: false; errors: Readonly<Record<string, string>> };

/** Words written in capitals in labels: dimensions (`2d`) and the file formats / domain acronyms command names use. */
const ACRONYMS: ReadonlySet<string> = new Set([
  'bom',
  'cfd',
  'csv',
  'dxf',
  'fea',
  'gltf',
  'ifc',
  'iges',
  'naca',
  'nurbs',
  'pdf',
  'pmi',
  'stl',
  'svg',
  'tpms',
]);

/** `add_box` -> "Add box"; `entityId` -> "Entity id"; `fillet_2d` -> "Fillet 2D"; `export_stl` -> "Export STL". */
export function humanizeName(name: string): string {
  const spaced = name
    .replace(/_/g, ' ')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .toLowerCase()
    .trim()
    .replace(/\b[a-z0-9]+\b/g, (word) => (ACRONYMS.has(word) || /^\d+d$/.test(word) ? word.toUpperCase() : word));
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Labels where the plain `humanizeName` would not say what the command does (the freeform / direct-editing commands). */
const COMMAND_LABELS: Readonly<Record<string, string>> = {
  push_pull_face: 'Push / pull face',
  replace_face: 'Flush face to plane',
  draft_faces: 'Draft faces',
  move_faces: 'Move faces (direct)',
  delete_faces: 'Delete faces (defeature)',
  edit_nurbs: 'Edit NURBS curve poles',
  edit_nurbs_surface: 'Edit NURBS surface poles',
  subdivision_to_nurbs: 'Convert cage to NURBS',
  loop_cut_cage: 'Loop cut (cage)',
  squash_steps: 'Squash history steps',
};

/** The palette / form title of a command: its override, else the humanized name. */
export function commandLabel(name: string): string {
  return COMMAND_LABELS[name] ?? humanizeName(name);
}

function isNumeric(type: ParamType | undefined): boolean {
  return type === 'number' || type === 'integer';
}

/** A value of the shape `spec` describes (numbers 0, text "...", the required keys of an object, one element of an array). */
function exampleValue(spec: ParamItemSpec, depth = 0): unknown {
  if (depth > 3) return null;
  if (spec.enum !== undefined && spec.enum.length > 0) return spec.enum[0];
  if (spec.type === 'number' || spec.type === 'integer') return 0;
  if (spec.type === 'string') return '...';
  if (spec.type === 'boolean') return true;
  if (spec.type === 'array') {
    const item = spec.items === undefined ? null : exampleValue(spec.items, depth + 1);
    return isNumeric(spec.items?.type) ? [item, item, item] : [item];
  }
  if (spec.type === 'object') {
    const properties = spec.properties ?? {};
    const keys = (spec.required ?? Object.keys(properties)).filter((key) => properties[key] !== undefined);
    return Object.fromEntries(keys.map((key) => [key, exampleValue(properties[key] as ParamSpec, depth + 1)]));
  }
  return null;
}

function fieldKind(spec: ParamSpec): FieldKind {
  if (spec.enum !== undefined && spec.enum.length > 0) return 'enum';
  if (isNumeric(spec.type)) return 'number';
  if (spec.type === 'string') return 'text';
  if (spec.type === 'boolean') return 'boolean';
  if (spec.type === 'array' && isNumeric(spec.items?.type)) return 'numberList';
  if (spec.type === 'array' && spec.items?.type === 'string' && spec.items.enum === undefined) return 'textList';
  return 'json';
}

/** One form field per schema property, required ones first (stable within each group). */
export function fieldsFromSchema(schema: ParamsSchema): FormField[] {
  const required = new Set(schema.required);
  const fields = Object.entries(schema.properties).map(
    ([name, spec]): FormField => ({
      name,
      kind: fieldKind(spec),
      label: humanizeName(name),
      description: spec.description,
      required: required.has(name),
      options: (spec.enum ?? []).map(String),
      example: fieldKind(spec) === 'json' ? JSON.stringify(exampleValue(spec)) : '',
    }),
  );
  return [...fields.filter((f) => f.required), ...fields.filter((f) => !f.required)];
}

const SINGLE_ID_FIELD = /^(id|entityId|targetId|sourceId|movingId|baseId|referenceId)$/;
const NUMBERED_ID_FIELD = /^(?:entity|line)Id([12])$/;
const MULTI_ID_FIELD = /^(ids|entityIds|targetIds|elementIds|surfaceIds)$/;

/** The selected id a single-id field defaults to, if any. */
function selectedIdFor(name: string, selection: readonly EntityId[]): EntityId | undefined {
  if (SINGLE_ID_FIELD.test(name)) return selection[0];
  const numbered = NUMBERED_ID_FIELD.exec(name);
  return numbered === null ? undefined : selection[Number(numbered[1]) - 1];
}

/** An optional `id` next to an optional `ids` are alternative sources ("pass only one"), e.g. extrude_profile. */
function hasAlternativeSources(fields: readonly FormField[]): boolean {
  const optional = (name: string): boolean => fields.some((field) => field.name === name && !field.required);
  return optional('id') && optional('ids');
}

/**
 * Pre-fill entity-id fields from the current selection so "select, then run" just works; required
 * enums / booleans start on the value their select shows (first option / `true`). Alternative sources get one
 * field: `id` for a single selected entity, `ids` for several.
 */
export function initialValues(fields: readonly FormField[], selection: readonly EntityId[]): FormValues {
  const values: Record<string, string> = {};
  const alternatives = hasAlternativeSources(fields);
  for (const field of fields) {
    const selectedId = field.kind === 'text' && !(alternatives && selection.length > 1) ? selectedIdFor(field.name, selection) : undefined;
    const fillsList = field.kind === 'textList' && MULTI_ID_FIELD.test(field.name) && !(alternatives && selection.length === 1);
    values[field.name] =
      selectedId ??
      (fillsList
        ? selection.join(', ')
        : field.kind === 'enum' && field.required
          ? (field.options[0] ?? '')
          : field.kind === 'boolean' && field.required
            ? 'true'
            : '');
  }
  return values;
}

const BOOLEAN_LABELS: Readonly<Record<string, string>> = { true: 'Yes', false: 'No' };

/**
 * What a select shows for an option value: multi-word snake_case reads as words ("heat_steady" -> "Heat steady"), booleans as
 * Yes / No; anything else verbatim (units "mm", axes "+x", codes "M10" keep their case). @pure
 */
export function optionLabel(option: string): string {
  return BOOLEAN_LABELS[option] ?? (/^[a-z][a-z0-9]*(_[a-z0-9]+)+$/.test(option) ? humanizeName(option) : option);
}

/**
 * Option picked by typing into a select: an exact (case-insensitive) match wins over the first
 * prefix match, so "m" selects "m" rather than "mm". @pure
 */
export function matchTypeahead(options: readonly string[], query: string): string | undefined {
  const needle = query.toLowerCase();
  if (needle === '') return undefined;
  return options.find((option) => option.toLowerCase() === needle) ?? options.find((option) => option.toLowerCase().startsWith(needle));
}

/** Text for one existing param value, the inverse of `parseField`; unusable values become blank. */
function formatParam(field: FormField, value: unknown): string {
  switch (field.kind) {
    case 'number':
      return typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    case 'boolean':
      return typeof value === 'boolean' ? String(value) : '';
    case 'numberList':
    case 'textList':
      return Array.isArray(value) ? value.map(String).join(', ') : '';
    case 'json':
      return value === undefined ? '' : JSON.stringify(value);
    case 'enum':
    case 'text':
      return typeof value === 'string' ? value : '';
  }
}

/** Pre-fill the form from an existing params object (editing a recorded step). @pure */
export function valuesFromParams(fields: readonly FormField[], params: Readonly<Record<string, unknown>>): FormValues {
  return Object.fromEntries(fields.map((field) => [field.name, formatParam(field, params[field.name])]));
}

function splitList(raw: string): string[] {
  return raw
    .split(/[,\s]+/)
    .map((part) => part.trim())
    .filter(Boolean);
}

/** Parse one non-empty raw value; a string result is an error message. */
function parseField(field: FormField, raw: string): { value: unknown } | string {
  switch (field.kind) {
    case 'number': {
      const value = parseNumber(raw);
      return value !== undefined ? { value } : 'Enter a number.';
    }
    case 'boolean':
      return { value: raw === 'true' };
    case 'numberList': {
      const values = splitList(raw).map(Number);
      return values.every(Number.isFinite) ? { value: values } : 'Enter numbers, e.g. 0, 0, 10.';
    }
    case 'textList':
      return { value: splitList(raw) };
    case 'json':
      try {
        return { value: JSON.parse(raw) as unknown };
      } catch {
        return 'Enter valid JSON.';
      }
    case 'enum':
    case 'text':
      return { value: raw };
  }
}

/**
 * Turn form text into a params object. Blank optional fields are omitted (the command default
 * applies); blank required fields and unparseable values are reported per field.
 */
export function parseFormValues(fields: readonly FormField[], values: FormValues): ParseResult {
  const params: Record<string, unknown> = {};
  const errors: Record<string, string> = {};
  for (const field of fields) {
    const raw = (values[field.name] ?? '').trim();
    if (raw === '') {
      if (field.required) errors[field.name] = 'Required.';
      continue;
    }
    const parsed = parseField(field, raw);
    if (typeof parsed === 'string') errors[field.name] = parsed;
    else params[field.name] = parsed.value;
  }
  return Object.keys(errors).length > 0 ? { ok: false, errors } : { ok: true, params };
}
