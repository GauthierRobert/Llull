import { defineCommand, z } from '@core/commands/schema';
import { changed } from '@core/commands/noop';
import type { CommandResult } from '@core/commands/types';
import { cellReference, loadSource } from '../importTable/sheetSource';
import { sourceFields } from '../importTable/sourceFields';
import { getPlantData, own, withPlantData } from '../model';
import {
  MAX_SELECT_CODE,
  MAX_SELECT_ENTRIES,
  MAX_SELECT_LABEL,
  MAX_SELECT_LISTS,
  SELECT_LIST_ID,
  entryProblem,
  type SelectEntry,
  type SelectList,
} from '../selectLists';
import { codeUses } from '../selectListUse';
import { refuse, type Refusal } from './params';

const MAX_REJECTED = 50;

type Flag = 'A' | 'M' | 'D';
interface Row {
  readonly code: string;
  readonly label?: string | undefined;
  readonly flag?: Flag | undefined;
  /** Where the row came from (`rows[3]`, `B7`), for rejections. */
  readonly at: string;
}

const HEADERS = {
  code: ['code', 'value', 'codelist value'],
  label: ['label', 'description', 'name', 'shortdescription'],
  flag: ['flag', 'action', 'mode'],
} as const;

function column(header: readonly string[], names: readonly string[]): number {
  return header.findIndex((text) => names.includes(text.trim().toLowerCase()));
}

/** The rows of a CSV / XLSX source (Code, Label, Flag columns by header), or the refusal. */
function rowsOfSource(params: { csv?: string | undefined; fileBase64?: string | undefined; sheet?: string | undefined }): Row[] | Refusal {
  const loaded = loadSource(params);
  if (!loaded.ok) return loaded;
  const { table } = loaded;
  const codeAt = column(table.header, HEADERS.code);
  if (codeAt < 0)
    return {
      code: 'DAT_IMPORT_KEY_MISSING',
      message: `the list has no Code column in row 1 (headers: ${table.header.join(', ')})`,
      paths: ['header'],
    };
  const labelAt = column(table.header, HEADERS.label);
  const flagAt = column(table.header, HEADERS.flag);
  if (table.rows.length > MAX_SELECT_ENTRIES + 1000)
    return {
      code: 'DAT_SELECT_LIST_INVALID',
      message: `${table.rows.length} rows: import at most ${MAX_SELECT_ENTRIES} entries`,
      paths: ['rows'],
    };
  const text = (cell: unknown): string | undefined =>
    cell === null || cell === undefined || typeof cell === 'object' ? undefined : String(cell).normalize('NFC').trim();
  const rows: Row[] = [];
  for (const row of table.rows) {
    const code = text(row.cells[codeAt]);
    if (code === undefined || code === '') continue;
    const at = cellReference(codeAt, row.row);
    const label = labelAt < 0 ? undefined : text(row.cells[labelAt]);
    const problem = entryProblem(code, label === '' ? undefined : label);
    if (problem !== null) return { code: 'DAT_SELECT_LIST_INVALID', message: `${at}: ${problem}`, paths: [at] };
    const flag = flagAt < 0 ? undefined : text(row.cells[flagAt])?.toUpperCase();
    if (flag !== undefined && flag !== '' && flag !== 'A' && flag !== 'M' && flag !== 'D') {
      const flagCell = cellReference(flagAt, row.row);
      return { code: 'DAT_SELECT_LIST_INVALID', message: `${flagCell}: the flag "${flag}" is not A, M or D`, paths: [flagCell] };
    }
    rows.push({ code, label: label === '' ? undefined : label, flag: flag === 'A' || flag === 'M' || flag === 'D' ? flag : undefined, at });
  }
  return rows;
}

interface Outcome {
  readonly entries: readonly SelectEntry[];
  readonly rejected: readonly { readonly row: string; readonly code: string; readonly reason: string }[];
  readonly added: number;
  readonly modified: number;
  readonly deleted: number;
}

/** Applies `rows` to the entries of the existing list: replace (the rows are the list) or bulkload (flags A / M / D, no flag = add or modify). */
function applyRows(
  mode: 'replace' | 'bulkload',
  existing: readonly SelectEntry[],
  rows: readonly Row[],
  inUse: (code: string) => boolean,
): Outcome {
  const rejected: Array<{ row: string; code: string; reason: string }> = [];
  let added = 0;
  let modified = 0;
  let deleted = 0;
  const entries = new Map<string, SelectEntry>(mode === 'replace' ? [] : existing.map((entry) => [entry.code, entry]));
  const before = new Set(existing.map((entry) => entry.code));
  const reject = (row: Row, reason: string): void => void rejected.push({ row: row.at, code: row.code, reason });
  for (const row of rows) {
    const known = entries.has(row.code);
    const entry: SelectEntry = { code: row.code, ...(row.label === undefined ? {} : { label: row.label }) };
    if (mode === 'replace') {
      if (known) reject(row, 'code listed twice');
      else {
        entries.set(row.code, entry);
        if (!before.has(row.code)) added += 1;
        else modified += 1;
      }
    } else if (row.flag === 'D') {
      if (!known) reject(row, 'D: no such code');
      else if (inUse(row.code)) reject(row, 'D: the code is in use by plant objects');
      else {
        entries.delete(row.code);
        deleted += 1;
      }
    } else if (row.flag === 'A' && known) reject(row, 'A: the code exists (use M, or no flag)');
    else if (row.flag === 'M' && !known) reject(row, 'M: no such code (use A, or no flag)');
    else {
      entries.set(row.code, entry);
      if (known) modified += 1;
      else added += 1;
    }
  }
  if (mode === 'replace') for (const old of existing) if (!entries.has(old.code)) deleted += 1;
  return { entries: [...entries.values()], rejected, added, modified, deleted };
}

/**
 * @affects plant.data.selectLists[id] (created, replaced or edited by flags); no plant object changes
 * @invariant a code in use by a plant object property (a class property with that selectList) is never removed; codes are unique in a list; mode replace makes the rows the list, bulkload applies A / M / D flags row by row (no flag = add or modify) on the existing list; atomic unless onRejected skip
 * @failure bad id / row / too many entries / flags in replace mode -> DAT_SELECT_LIST_INVALID; rejected rows -> DAT_SELECT_ROW_REJECTED; a removal of a used code -> DAT_SELECT_IN_USE; unreadable file -> DAT_IMPORT_FORMAT; document unchanged
 */
export const importSelectList = defineCommand({
  name: 'import_select_list',
  description:
    'Import a project SELECT LIST (code list): the allowed codes for text properties such as fluid code, insulation purpose, support type or required action. A plant class property references it with selectList: "<id>" ' +
    '(define_plant_class), and every assignment (assign_plant_object, set_plant_properties, imports) is validated against the codes. Give the entries as rows [{ code, label?, flag? }] OR as a CSV / .xlsx (columns Code, optional Label, optional Flag; fileBase64 or csv). ' +
    'mode "replace" (default): the rows become the whole list (flags are refused); a removed code that plant objects still use is refused DAT_SELECT_IN_USE. mode "bulkload" (catalogue bulkload semantics): each row carries a flag A (add: the code must not exist), M (modify the label: the code must exist), D (delete: must exist and not be in use), no flag = add or modify; the list is created when absent. ' +
    'onRejected "refuse" (default) applies nothing when any row is rejected; "skip" applies the valid rows. Returns data = { id, count, added, modified, deleted, rejected [{ row, code, reason }], entries [{ code, label }] }. ' +
    'Refusals: DAT_SELECT_LIST_INVALID, DAT_SELECT_ROW_REJECTED, DAT_SELECT_IN_USE, DAT_IMPORT_FORMAT, DAT_IMPORT_KEY_MISSING. Next: define_plant_class with selectList, set_plant_properties.',
  params: z.object({
    id: z.string().describe('List id: a letter, then letters, digits or _ (at most 64), e.g. "FluidCode".'),
    title: z.string().max(MAX_SELECT_LABEL).optional().describe('Human title of the list.'),
    rows: z
      .array(
        z.object({
          code: z.string().min(1).max(MAX_SELECT_CODE).describe('The code a property value must equal.'),
          label: z.string().max(MAX_SELECT_LABEL).optional().describe('Description shown next to the code.'),
          flag: z
            .enum(['A', 'M', 'D'])
            .optional()
            .describe('Bulkload flag (mode bulkload): A add, M modify, D delete; none = add or modify.'),
        }),
      )
      .max(MAX_SELECT_ENTRIES + 1000)
      .optional()
      .describe('The entries, instead of a file.'),
    mode: z.enum(['replace', 'bulkload']).optional().describe('replace (default) or bulkload (A / M / D flags).'),
    onRejected: z
      .enum(['refuse', 'skip'])
      .optional()
      .describe('refuse (default): any rejected row refuses the import; skip: apply the valid rows.'),
    ...sourceFields,
    csv: sourceFields.csv.describe('The CSV text instead of rows (header row: Code, Label, Flag). Send rows, csv or fileBase64.'),
    fileBase64: sourceFields.fileBase64.describe('An .xlsx or .csv file as base64 instead of rows. Send rows, csv or fileBase64.'),
  }),
  run: (doc, params): CommandResult => {
    const fail = (refusal: Refusal): CommandResult => refuse(doc, 'import_select_list', refusal);
    if (!SELECT_LIST_ID.test(params.id))
      return fail({
        code: 'DAT_SELECT_LIST_INVALID',
        message: `id "${params.id}" must be a letter followed by letters, digits or _ (at most 64)`,
        paths: ['id'],
      });
    const sources = [params.rows, params.csv, params.fileBase64].filter((value) => value !== undefined).length;
    if (sources !== 1)
      return fail({ code: 'DAT_SELECT_LIST_INVALID', message: 'send exactly one of rows, csv and fileBase64', paths: ['rows'] });
    const mode = params.mode ?? 'replace';
    const rows: Row[] | Refusal =
      params.rows === undefined
        ? rowsOfSource(params)
        : params.rows.map((row, index) => ({
            code: row.code.normalize('NFC').trim(),
            label: row.label,
            flag: row.flag,
            at: `rows[${index}]`,
          }));
    if (!Array.isArray(rows)) return fail(rows as Refusal);
    const data = getPlantData(doc);
    const existing = own(data.selectLists ?? {}, params.id);
    if (existing === undefined && Object.keys(data.selectLists ?? {}).length >= MAX_SELECT_LISTS)
      return fail({ code: 'DAT_SELECT_LIST_INVALID', message: `more than ${MAX_SELECT_LISTS} select lists`, paths: ['id'] });
    if (mode === 'replace' && rows.some((row) => row.flag !== undefined))
      return fail({ code: 'DAT_SELECT_LIST_INVALID', message: 'flags A / M / D need mode "bulkload"', paths: ['mode'] });
    const empty = rows.find((row) => row.code === '');
    if (empty !== undefined) return fail({ code: 'DAT_SELECT_LIST_INVALID', message: `${empty.at}: the code is empty`, paths: [empty.at] });
    const uses = codeUses(data, params.id);
    const outcome = applyRows(mode, existing?.entries ?? [], rows, (code) => uses.has(code));
    const kept = new Set(outcome.entries.map((entry) => entry.code));
    const used = (existing?.entries ?? [])
      .filter((entry) => !kept.has(entry.code))
      .flatMap((entry) => (uses.get(entry.code) ?? []).map((use) => ({ ...use, code: entry.code })));
    if (used.length > 0)
      return fail({
        code: 'DAT_SELECT_IN_USE',
        message: `${[...new Set(used.map((use) => use.code))].slice(0, 5).join(', ')} still used by ${used.length} plant object propert${used.length === 1 ? 'y' : 'ies'} (${used
          .slice(0, 3)
          .map((use) => `${use.tag}.${use.property}`)
          .join(', ')})`,
        ids: [...new Set(used.map((use) => use.objectId))].slice(0, MAX_REJECTED),
        paths: ['rows'],
        detail: { used: used.slice(0, MAX_REJECTED) },
      });
    if (outcome.entries.length > MAX_SELECT_ENTRIES)
      return fail({
        code: 'DAT_SELECT_LIST_INVALID',
        message: `the list would hold ${outcome.entries.length} entries (at most ${MAX_SELECT_ENTRIES})`,
        paths: ['rows'],
      });
    if (outcome.rejected.length > 0 && params.onRejected !== 'skip')
      return fail({
        code: 'DAT_SELECT_ROW_REJECTED',
        message: `${outcome.rejected.length} row(s) rejected, nothing applied; first: ${(outcome.rejected[0] as { row: string; reason: string }).row} ${(outcome.rejected[0] as { reason: string }).reason}`,
        paths: outcome.rejected.slice(0, MAX_REJECTED).map((entry) => entry.row),
        detail: { rejected: outcome.rejected.slice(0, MAX_REJECTED), rejectedCount: outcome.rejected.length },
      });
    const list: SelectList = {
      id: params.id,
      ...(params.title === undefined ? (existing?.title === undefined ? {} : { title: existing.title }) : { title: params.title }),
      entries: outcome.entries,
    };
    const next = withPlantData(doc, { ...data, selectLists: { ...data.selectLists, [params.id]: list } });
    const result = {
      id: params.id,
      count: list.entries.length,
      added: outcome.added,
      modified: outcome.modified,
      deleted: outcome.deleted,
      rejected: outcome.rejected.slice(0, MAX_REJECTED),
      entries: list.entries,
    };
    return {
      ...changed(
        next,
        `import_select_list: ${params.id} ${existing === undefined ? 'created' : 'updated'} (${mode}): ${list.entries.length} entr${list.entries.length === 1 ? 'y' : 'ies'}, ${outcome.added} added, ${outcome.modified} modified, ${outcome.deleted} deleted${outcome.rejected.length === 0 ? '' : `, ${outcome.rejected.length} rejected and skipped`}.`,
        [params.id],
      ),
      data: result,
    };
  },
});
