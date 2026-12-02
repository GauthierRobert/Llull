/**
 * Label templates (FR-S3P-35): literal text with `{field}` placeholders over the properties of a drawn object. A template whose field the object does not have
 * prints nothing for that object. Pure.
 */

import { MAX_TEMPLATE_LENGTH } from './limits';

export const LABEL_FIELDS = [
  'id',
  'tag',
  'kind',
  'name',
  'discipline',
  'description',
  'lineNumber',
  'dn',
  'spec',
  'service',
  'system',
  'type',
  'weight',
  'cl',
  'top',
  'bottom',
] as const;
export type LabelField = (typeof LABEL_FIELDS)[number];

const FIELD_SET: ReadonlySet<string> = new Set(LABEL_FIELDS);
const MAX_TEMPLATE = MAX_TEMPLATE_LENGTH;

export type Properties = Readonly<Record<string, string | number>>;

/** Why `template` cannot be used: `unknown` names the first unknown field, `syntax` a malformed template; null when valid. */
export function templateProblem(
  template: string,
): { readonly code: 'DRW_LABEL_SYNTAX' | 'DRW_LABEL_UNKNOWN_FIELD'; readonly message: string } | null {
  if (template.length === 0 || template.length > MAX_TEMPLATE)
    return { code: 'DRW_LABEL_SYNTAX', message: `a template is 1 to ${MAX_TEMPLATE} characters` };
  const stripped = template.replace(/\{[^{}]*\}/g, '');
  if (/[{}]/.test(stripped)) return { code: 'DRW_LABEL_SYNTAX', message: 'stray or nested brace: write placeholders as {field}' };
  const unknown = templateFields(template).find((field) => !FIELD_SET.has(field));
  return unknown === undefined
    ? null
    : { code: 'DRW_LABEL_UNKNOWN_FIELD', message: `unknown field {${unknown}} (fields: ${LABEL_FIELDS.join(', ')})` };
}

/** Field names of `template` in order of appearance. */
export const templateFields = (template: string): string[] => [...template.matchAll(/\{([^{}]*)\}/g)].map((match) => match[1] as string);

/** The text of `template` for `properties`, or null when a field is missing or empty. */
export function renderTemplate(template: string, properties: Properties): string | null {
  let missing = false;
  const text = template.replace(/\{([^{}]*)\}/g, (_whole, field: string) => {
    const value = Object.hasOwn(properties, field) ? properties[field] : undefined;
    if (value === undefined || value === '') missing = true;
    return String(value ?? '');
  });
  return missing ? null : text;
}

/** An inline template (has a placeholder brace) versus the id of a label rule. */
export const isInlineTemplate = (reference: string): boolean => reference.includes('{') || reference.includes('}');
