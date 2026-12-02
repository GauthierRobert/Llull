/**
 * Select lists (plant 08 DAT, gap 12 S3P-REF-04): project-wide lists of codes (fluid codes, insulation purposes, support types, required actions) that properties of plant classes
 * reference (`PropertyDefinition.selectList`) and that assignment validates against. A list is `{ id, title?, entries [{ code, label? }] }`, codes unique within it.
 * @invariant pure; the bounds here are the ones `import_select_list` and the load-time check both use
 */

import { z } from '@core/commands/schema';
import { sliceSchemaErrors } from '@core/plugins/sliceSchema';
import { resolvedOrNull } from './classes';
import type { PlantDataModel } from './model';

export const SELECT_LIST_ID = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const MAX_SELECT_LISTS = 500;
export const MAX_SELECT_ENTRIES = 5000;
export const MAX_SELECT_CODE = 120;
export const MAX_SELECT_LABEL = 240;

export interface SelectEntry {
  readonly code: string;
  readonly label?: string | undefined;
}

export interface SelectList {
  readonly id: string;
  readonly title?: string | undefined;
  readonly entries: readonly SelectEntry[];
}

export type SelectLists = Readonly<Record<string, SelectList>>;

const entrySchema = z.object({ code: z.string().min(1).max(MAX_SELECT_CODE), label: z.string().max(MAX_SELECT_LABEL).optional() });
const listSchema = z.object({
  id: z.string().regex(SELECT_LIST_ID),
  title: z.string().max(MAX_SELECT_LABEL).optional(),
  entries: z.array(entrySchema).max(MAX_SELECT_ENTRIES),
});
const listsSchema = z.record(z.string(), listSchema);

/** Errors of the raw `plant.data.selectLists` (empty when absent or valid): shape, keys equal ids, codes unique in a list. */
export function selectListErrors(raw: unknown): string[] {
  if (raw === undefined) return [];
  const shape = sliceSchemaErrors(listsSchema, raw, 'plant.data.selectLists');
  if (shape.length > 0) return shape;
  const lists = raw as Record<string, z.infer<typeof listSchema>>;
  const errors: string[] = [];
  if (Object.keys(lists).length > MAX_SELECT_LISTS) errors.push(`plant.data.selectLists: more than ${MAX_SELECT_LISTS} lists`);
  for (const [key, list] of Object.entries(lists)) {
    if (list.id !== key) errors.push(`plant.data.selectLists.${key}.id must equal its key`);
    const codes = new Set<string>();
    for (const entry of list.entries) {
      if (codes.has(entry.code)) errors.push(`plant.data.selectLists.${key}: code ${JSON.stringify(entry.code)} is listed twice`);
      codes.add(entry.code);
    }
  }
  return errors;
}

/** Why `value` is not a code of list `listId`, or null. A list that is not in the project is a problem of its own. */
export function selectProblem(lists: SelectLists | undefined, listId: string, value: string): string | null {
  const list = lists !== undefined && Object.hasOwn(lists, listId) ? lists[listId] : undefined;
  if (list === undefined) return `select list ${listId} is not in the project (import_select_list)`;
  if (list.entries.some((entry) => entry.code === value)) return null;
  const shown = list.entries.slice(0, 12).map((entry) => entry.code);
  return `${JSON.stringify(value)} is not a code of select list ${listId} (${shown.join(', ')}${list.entries.length > shown.length ? ', ...' : ''})`;
}

/** The plant objects whose property holds code `code` of list `listId` (one entry per object and property). */
export function usesOfCode(
  data: PlantDataModel,
  listId: string,
  code: string,
): Array<{ readonly objectId: string; readonly tag: string; readonly property: string }> {
  const uses: Array<{ objectId: string; tag: string; property: string }> = [];
  for (const id of data.objectOrder) {
    const object = Object.hasOwn(data.objects, id) ? data.objects[id] : undefined;
    const resolved = object === undefined ? null : resolvedOrNull(data, object.className);
    if (object === undefined || resolved === null) continue;
    for (const definition of resolved.properties)
      if (definition.selectList === listId && object.properties[definition.name] === code)
        uses.push({ objectId: id, tag: object.tag, property: definition.name });
  }
  return uses;
}

/** No lists: what a document without select lists is checked against (one shared object, no allocation per value). */
export const NO_SELECT_LISTS: SelectLists = {};
