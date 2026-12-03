import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed, report } from '@core/commands/noop';
import type { CadDocument } from '@core/model/types';
import type { PipeLine } from '@aec/plant/types';
import { findSpec, latestApproved, latestSpec } from '../../spec/store';
import { rereadRequest, resolveInsulation } from '../insulation';
import { derivedRevision } from '../lineSpecRevision';
import { partChanges, type PartChange } from '../lineSpecImpact';
import { lineNumberTemplate, renderLineNumber } from '../lineNumber';
import { getPiping, refuse, withPiping } from '../model';
import { rederive } from '../runUpdate';
import { deriveRun } from '../routeParts';
import { createSpecLookup, isMiss } from '../specLookup';

interface Move {
  readonly line: PipeLine;
  readonly from: number | null;
  readonly to: number;
  readonly draft: boolean;
}

/** The pin to store for a line moved to `to`: none when that is the newest approved revision (the line follows it), else the revision itself. */
function movedLine(doc: CadDocument, line: PipeLine, to: number): { line: PipeLine; note: string | null } {
  const { specRevision: _pin, ...rest } = line;
  const base: PipeLine = latestApproved(doc, line.spec)?.revision === to ? rest : { ...rest, specRevision: to };
  if (line.insulation?.source !== 'spec') return { line: base, note: null };
  const lookup = createSpecLookup(doc, line.spec, to);
  const read = isMiss(lookup) ? lookup : resolveInsulation(lookup, line.dn, line.designTempC, rereadRequest(line.insulation));
  if (isMiss(read))
    return { line: base, note: `line ${line.lineNumber}: insulation not re-read (${read.detail}); kept ${line.insulation.thicknessMm} mm` };
  const template = lineNumberTemplate(getPiping(doc)).value;
  const follows = line.lineNumber === renderLineNumber(template, line);
  const renumbered = follows ? renderLineNumber(template, { ...base, insulation: read }) : line.lineNumber;
  const taken =
    renumbered !== line.lineNumber &&
    Object.values(getPiping(doc).lines).some((other) => other.id !== line.id && other.lineNumber === renumbered);
  return { line: { ...base, insulation: read, lineNumber: taken ? line.lineNumber : renumbered }, note: null };
}

/**
 * @affects plant.piping.lines[].specRevision, derived parts of the lines' runs (plant.piping.entityIds, entities); dryRun: none
 * @invariant a line that is already derived with the target revision is left alone; the target is the newest approved revision unless `revision` is
 *   given (a draft only by that explicit choice); atomic: when any run no longer derives nothing changes; dryRun lists, per run, the parts that change size /
 *   type / rating / outside diameter / wall or appear / disappear, and changes nothing
 * @failure neither lineIds nor all, or both -> RTE_UPDATE_LINES_INVALID; unknown line -> RTE_UNKNOWN_LINE; unknown spec revision -> RTE_SPEC_UNKNOWN;
 *   a run that does not derive with the revision -> its RTE_* code (dryRun reports it in data.blocked)
 */
export const updateLinesToSpec = defineCommand({
  name: 'update_lines_to_spec',
  description:
    'Synchronize routed pipe lines with their spec (S3D "Synchronize Model with Catalog"): re-derive the lines to the newest APPROVED revision of their spec. ' +
    'Approving a new revision (approve_pipe_spec) never re-derives a routed line silently: it pins the line to the revision it was derived with and marks it out of date ' +
    '(check_piping RTE_SPEC_REVISION_STALE, todo_list). Give lineIds (line ids) or all: true; a line already on the target revision is skipped. ' +
    'revision (lineIds only) is an explicit choice of a spec revision, which may be a draft (drafts never drive a line otherwise). ' +
    'dryRun: true changes nothing and returns the impact list: per run the parts that change size, type, rating, outside diameter or wall, or appear / disappear. ' +
    'Spec-table insulation is read again from the new revision. Atomic: when a run cannot derive with the revision (missing row, leg too short) nothing changes. ' +
    'Returns data { dryRun, target, lines [{ lineId, lineNumber, specId, fromRevision, toRevision, draft, runIds }], skipped [lineId], impact [{ runId, lineId, parts [{ partId, kind, changes, before, after }] }], changedParts, blocked, notes }. ' +
    'Refusals: RTE_UPDATE_LINES_INVALID, RTE_UNKNOWN_LINE, RTE_SPEC_UNKNOWN, and the RTE_* code of the first run that no longer derives. Next: check_piping, piping_takeoff.',
  params: z.object({
    lineIds: z.array(z.string()).min(1).optional().describe('Line ids to update (affected[0] of create_pipeline). Give lineIds or all.'),
    all: z
      .boolean()
      .optional()
      .describe('true: every line of the document whose spec has a newer approved revision than the one it is derived with.'),
    revision: z
      .number()
      .int()
      .positive()
      .optional()
      .describe(
        'Explicit spec revision to derive the lines with (with lineIds): it may be a draft or an older revision. Default: the newest approved revision.',
      ),
    dryRun: z
      .boolean()
      .optional()
      .describe('true: list the impact (parts that change, runs that would break) and change nothing. Default false.'),
  }),
  run: (doc, params): CommandResult => {
    const piping = getPiping(doc);
    const dryRun = params.dryRun === true;
    if ((params.lineIds === undefined) === (params.all !== true) || (params.all === true && params.revision !== undefined))
      return refuse(
        doc,
        'update_lines_to_spec',
        'RTE_UPDATE_LINES_INVALID',
        'give exactly one of lineIds and all: true; revision goes with lineIds only',
        [],
        ['lineIds'],
      );
    const unknown = (params.lineIds ?? []).filter((id) => piping.lines[id] === undefined);
    if (unknown.length > 0)
      return refuse(doc, 'update_lines_to_spec', 'RTE_UNKNOWN_LINE', `no pipe line ${unknown.map((id) => `"${id}"`).join(', ')}`, unknown, [
        'lineIds',
      ]);
    const wanted = params.lineIds === undefined ? piping.lineOrder : [...new Set(params.lineIds)];
    const moves: Move[] = [];
    const skipped: string[] = [];
    for (const id of wanted) {
      const line = piping.lines[id];
      if (line === undefined) continue;
      const target =
        params.revision === undefined
          ? (latestApproved(doc, line.spec) ?? latestSpec(doc, line.spec))
          : findSpec(doc, line.spec, params.revision);
      if (target === undefined)
        return refuse(
          doc,
          'update_lines_to_spec',
          'RTE_SPEC_UNKNOWN',
          `no spec "${line.spec}"${params.revision === undefined ? '' : ` revision ${params.revision}`} for line ${line.lineNumber}`,
          [line.id],
          ['revision'],
        );
      const from = derivedRevision(doc, line) ?? null;
      if (from === target.revision) skipped.push(id);
      else moves.push({ line, from, to: target.revision, draft: target.status === 'draft' });
    }
    const lines = moves.map((move) => ({
      lineId: move.line.id,
      lineNumber: move.line.lineNumber,
      specId: move.line.spec,
      fromRevision: move.from,
      toRevision: move.to,
      draft: move.draft,
      runIds: piping.runOrder.filter((runId) => piping.runs[runId]?.lineId === move.line.id),
    }));
    if (moves.length === 0)
      return report(doc, `update_lines_to_spec: ${skipped.length} line(s) already on the target spec revision; nothing changed.`, {
        dryRun,
        lines: [],
        skipped,
        impact: [],
        changedParts: 0,
        blocked: null,
        notes: [],
      });
    const notes: string[] = [];
    const stored = moves.reduce((working, move) => {
      const moved = movedLine(working, move.line, move.to);
      if (moved.note !== null) notes.push(moved.note);
      return withPiping(working, { ...getPiping(working), lines: { ...getPiping(working).lines, [move.line.id]: moved.line } });
    }, doc);
    const runIds = lines.flatMap((entry) => entry.runIds);
    const result = runIds.length === 0 ? null : rederive(stored, runIds);
    const blocked = result !== null && !result.ok ? { runId: result.runId, code: result.code, message: result.message } : null;
    if (blocked !== null && !dryRun)
      return refuse(doc, 'update_lines_to_spec', blocked.code, `run ${blocked.runId}: ${blocked.message}`, [blocked.runId], ['lineIds']);
    const impact =
      result === null || !result.ok
        ? []
        : result.runIds.flatMap((runId) => {
            const run = piping.runs[runId];
            const before = run === undefined ? undefined : deriveRun(doc, run);
            const after = result.derivations[runId];
            const parts: PartChange[] = after === undefined ? [] : partChanges(before?.ok === true ? before.parts : [], after.parts);
            return parts.length === 0 ? [] : [{ runId, lineId: run?.lineId ?? null, parts }];
          });
    const changedParts = impact.reduce((sum, entry) => sum + entry.parts.length, 0);
    const data = { dryRun, lines, skipped, impact, changedParts, blocked, notes };
    const text = `${moves.length} line(s) (${runIds.length} run(s)) to ${moves.map((move) => `${move.line.lineNumber} r${move.from} -> r${move.to}${move.draft ? ' (draft, explicit)' : ''}`).join(', ')}; ${changedParts} part(s) change${blocked === null ? '' : `; BLOCKED at ${blocked.runId}: ${blocked.code}`}`;
    if (dryRun) return report(doc, `update_lines_to_spec dry run: ${text}; nothing changed.`, data);
    const document = result !== null && result.ok ? result.document : stored;
    return {
      ...changed(document, `update_lines_to_spec: ${text}${notes.length === 0 ? '' : `; ${notes.join('; ')}`}.`, [
        ...moves.map((move) => move.line.id),
        ...(result !== null && result.ok ? result.runIds : []),
      ]),
      data,
    };
  },
});
