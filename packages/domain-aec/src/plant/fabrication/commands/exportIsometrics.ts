import { confirmExportControlled, defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { exportRefusal, report } from '@core/commands/noop';
import type { CadDocument } from '@core/model/types';
import { appendAll } from '@lib/appendAll';
import type { PipeLine, PipingModel } from '@aec/plant/types';
import { getPiping } from '../../piping/model';
import { refuseIso } from '../codes';
import { allLineIds } from '../lineNetwork';
import { drawIsometric, isometricParams, type IsometricParams } from './exportIsometric';

/** The options every drawing of the batch shares (everything of `export_isometric` except the line, the spool and the confirmation). */
const batchOptions = isometricParams.omit({ lineId: true, spoolId: true, confirmExportControlled: true });

const queryShape = z.object({
  lineNumber: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe('Line number pattern: * matches any characters, ? one character (e.g. "P-10*"). Case sensitive.'),
  service: z.string().min(1).optional().describe('Service code of a routed line, e.g. "CW".'),
  spec: z.string().min(1).optional().describe('Spec id a routed line uses (its own or that of one of its spec-break runs), e.g. "CS150".'),
  minDn: z.number().positive().optional().describe('Smallest line size DN of a routed line.'),
  maxDn: z.number().positive().optional().describe('Largest line size DN of a routed line.'),
  from: z.string().min(1).optional().describe('Text the line "from" contains (routed line, case-insensitive).'),
  to: z.string().min(1).optional().describe('Text the line "to" contains (routed line, case-insensitive).'),
});

type Query = z.infer<typeof queryShape>;

const MAX_LINES = 200;

/** Wildcard match (* any run of characters, ? one character) in linear time: runs of `*` collapse and the matcher backtracks only to the last `*` (no regular expression, so no ReDoS). */
function globMatches(pattern: string, text: string): boolean {
  let [p, t, star, mark] = [0, 0, -1, 0];
  while (t < text.length) {
    if (p < pattern.length && (pattern[p] === '?' || pattern[p] === text[t])) {
      p++;
      t++;
    } else if (p < pattern.length && pattern[p] === '*') {
      star = p++;
      mark = t;
    } else if (star >= 0) {
      p = star + 1;
      t = ++mark;
    } else return false;
  }
  while (pattern[p] === '*') p++;
  return p === pattern.length;
}

/** The specs a routed line uses: its own and those of its spec-break runs. */
const specsOf = (piping: PipingModel, line: PipeLine): string[] => [
  line.spec,
  ...piping.runOrder.flatMap((id) => {
    const run = piping.runs[id];
    return run?.lineId === line.id && run.spec !== undefined ? [run.spec] : [];
  }),
];

/** The lines (routed ids, imported PCF line numbers, legacy line numbers) that match every given member of `query`; the members other than lineNumber only match routed lines. */
function matching(doc: CadDocument, query: Query): string[] {
  const piping = getPiping(doc);
  const pattern = query.lineNumber === undefined ? null : query.lineNumber.replace(/\*+/g, '*');
  const routedOnly =
    query.service !== undefined ||
    query.spec !== undefined ||
    query.minDn !== undefined ||
    query.maxDn !== undefined ||
    query.from !== undefined ||
    query.to !== undefined;
  return allLineIds(doc).filter((id) => {
    const line = piping.lines[id];
    if (line === undefined) return !routedOnly && (pattern === null || globMatches(pattern, id));
    return (
      (pattern === null || globMatches(pattern, line.lineNumber)) &&
      (query.service === undefined || line.service === query.service) &&
      (query.spec === undefined || specsOf(piping, line).includes(query.spec)) &&
      (query.minDn === undefined || line.dn >= query.minDn) &&
      (query.maxDn === undefined || line.dn <= query.maxDn) &&
      (query.from === undefined || (line.from ?? '').toLowerCase().includes(query.from.toLowerCase())) &&
      (query.to === undefined || (line.to ?? '').toLowerCase().includes(query.to.toLowerCase()))
    );
  });
}

interface DrawnLine {
  readonly lineId: string;
  readonly files: readonly string[];
  readonly sheets: number;
  readonly reviewRequired: boolean;
  readonly warnings: number;
}

/**
 * @affects none (query: returns the same document; the files are in `data.files[]`)
 * @invariant one export_isometric drawing per selected line, byte-identical to the single-line command with the same options; one export gate for the whole batch; a line that cannot be drawn is listed in data.failed and the others are still drawn
 * @failure none of lineIds / query / all, or more than one -> ISO_PARAM_INVALID; no line matches -> ISO_LINE_NOT_FOUND; more than 200 lines -> ISO_PARAM_INVALID; export-controlled content without confirmation -> MAT_EXPORT_CONTROLLED
 */
export const exportIsometrics = defineCommand({
  name: 'export_isometrics',
  annotations: { readOnly: true, idempotent: true },
  description:
    'Isometric drawings by query / batch (Isogen "isometric by query"): one isometric per selected pipe line with the same options as export_isometric (style, paper, formats, tables, northArrow, compareToIssue, revision). ' +
    'Select with exactly one of lineIds (line ids / imported line numbers), query (lineNumber pattern with * and ?, service, spec, minDn, maxDn, from, to: every given member must match; members other than lineNumber match routed lines only) or all: true. At most 200 lines. ' +
    'Each line is drawn exactly as export_isometric would draw it alone (same bytes), under the define_isometric settings of that line when stored; the export-controlled gate is asked once for the batch. ' +
    'A line that cannot be drawn (not connected, no piping) is listed in data.failed with its ISO_* code and the rest are still drawn. ' +
    'Returns data = { count, lines: [{ lineId, files: [name], sheets, reviewRequired, warnings }], files: [{ lineId, name, format, content, sha256 }], failed: [{ lineId, code, summary }], selected: [lineId] }. Save with llull export_isometrics --save <dir>. ' +
    'Refusals (document unchanged): ISO_PARAM_INVALID, ISO_LINE_NOT_FOUND, MAT_EXPORT_CONTROLLED, MAT_HUMAN_GATE.',
  params: batchOptions.extend({
    lineIds: z
      .array(z.string().min(1))
      .min(1)
      .max(MAX_LINES)
      .optional()
      .describe('Line ids to draw (routed line id, imported PCF line number, legacy pipe line number).'),
    query: queryShape.optional().describe('Select the lines that match every given member.'),
    all: z.boolean().optional().describe('true: every line of the document that has piping.'),
    confirmExportControlled,
  }),
  run: (doc, params, ctx): CommandResult => {
    const refused = exportRefusal(doc, 'export_isometrics', 'sheet', params.confirmExportControlled, ctx);
    if (refused !== null) return refused;
    const given = [params.lineIds !== undefined, params.query !== undefined, params.all === true].filter(Boolean).length;
    if (given !== 1)
      return refuseIso(doc, 'export_isometrics', 'ISO_PARAM_INVALID', 'give exactly one of lineIds, query and all: true', [], ['lineIds']);
    const selected =
      params.lineIds !== undefined
        ? [...new Set(params.lineIds)]
        : params.query !== undefined
          ? matching(doc, params.query)
          : allLineIds(doc);
    if (selected.length === 0)
      return refuseIso(
        doc,
        'export_isometrics',
        'ISO_LINE_NOT_FOUND',
        params.all === true ? 'the document has no piping' : 'no line matches',
        [],
        [params.query === undefined ? 'lineIds' : 'query'],
      );
    if (selected.length > MAX_LINES)
      return refuseIso(
        doc,
        'export_isometrics',
        'ISO_PARAM_INVALID',
        `${selected.length} lines match, at most ${MAX_LINES} per call: narrow the query`,
        [],
        ['query'],
      );
    const { lineIds: _ids, query: _query, all: _all, confirmExportControlled: _confirm, ...options } = params;
    const drawn: DrawnLine[] = [];
    const files: Array<Record<string, unknown>> = [];
    const failed: Array<{ lineId: string; code: string; summary: string }> = [];
    for (const lineId of selected) {
      const result = drawIsometric(doc, { ...options, lineId } as IsometricParams);
      const data = result.data as
        | { files?: Array<Record<string, unknown>>; sheets?: unknown[]; reviewRequired?: boolean; warnings?: unknown[] }
        | undefined;
      if (result.rejected === true || data === undefined) {
        failed.push({ lineId, code: result.error?.code ?? 'ISO_PARAM_INVALID', summary: result.summary });
        continue;
      }
      const own: Array<Record<string, unknown>> = (data.files ?? []).map((file) => ({ lineId, ...file }));
      appendAll(files, own);
      drawn.push({
        lineId,
        files: own.map((file) => String(file['name'])),
        sheets: Array.isArray(data.sheets) ? data.sheets.length : 0,
        reviewRequired: data.reviewRequired !== false,
        warnings: Array.isArray(data.warnings) ? data.warnings.length : 0,
      });
    }
    return report(
      doc,
      `export_isometrics: ${drawn.length} of ${selected.length} line(s) drawn, ${files.length} file(s)${failed.length === 0 ? '' : `; ${failed.length} failed (${failed.map((entry) => `${entry.lineId}: ${entry.code}`).join(', ')})`}.`,
      { count: drawn.length, lines: drawn, files, failed, selected },
    );
  },
});
