import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed, report } from '@core/commands/noop';
import { partChanges, type PartChange } from '../lineSpecImpact';
import { applyMoves, planMoves } from '../lineSpecMoves';
import { getPiping, refuse } from '../model';
import { rederive } from '../runUpdate';
import { deriveRun } from '../routeParts';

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
    '(check_piping RTE_SPEC_REVISION_STALE, todo_list). Give lineIds (line ids) or all: true; a line already on the target revision is skipped, and without `revision` a line only moves FORWARD to a newer approved revision (an explicit pin on a draft is never moved back). ' +
    'revision (lineIds only) is an explicit choice of a spec revision, which may be a draft (drafts never drive a line otherwise). ' +
    'dryRun: true changes nothing and returns the impact list: per run the parts that change size, type, rating, outside diameter or wall, or appear / disappear. ' +
    'Spec-table insulation is read again from the new revision. Atomic: when a run cannot derive with the revision (missing row, leg too short) nothing changes. ' +
    'Spec-break runs (set_run_spec) of the lines move to the newest approved revision of their own spec. Returns data { dryRun, lines [{ lineId, lineNumber, lineNumberAfter (the template renumbering), specId, fromRevision, toRevision, draft, insulationBefore, insulationAfter (spec-table insulation read again from the new revision), runIds }], runSpecs [{ runId, specId, fromRevision, toRevision }], skipped [lineId], impact [{ runId, lineId, parts [{ partId, kind, changes, before, after }] }], changedParts, blocked, notes }. ' +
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
    const plan = planMoves(doc, wanted, params.revision);
    if (!('moves' in plan))
      return refuse(
        doc,
        'update_lines_to_spec',
        'RTE_SPEC_UNKNOWN',
        `no spec "${plan.specId}"${params.revision === undefined ? '' : ` revision ${params.revision}`} for line ${plan.lineNumber}`,
        [plan.lineId],
        ['revision'],
      );
    const { moves, runMoves, skipped } = plan;
    const runSpecs = runMoves.map((move) => ({ runId: move.run.id, specId: move.specId, fromRevision: move.from, toRevision: move.to }));
    if (moves.length + runMoves.length === 0)
      return report(doc, `update_lines_to_spec: ${skipped.length} line(s) already on the target spec revision; nothing changed.`, {
        dryRun,
        lines: [],
        runSpecs: [],
        skipped,
        impact: [],
        changedParts: 0,
        blocked: null,
        notes: [],
      });
    const { document: stored, notes, changes } = applyMoves(doc, plan);
    const lines = moves.map((move) => {
      const change = changes.find((entry) => entry.lineId === move.line.id);
      return {
        lineId: move.line.id,
        lineNumber: move.line.lineNumber,
        lineNumberAfter: change?.lineNumberAfter ?? move.line.lineNumber,
        specId: move.line.spec,
        fromRevision: move.from,
        toRevision: move.to,
        draft: move.draft,
        insulationBefore: change?.insulationBefore ?? null,
        insulationAfter: change?.insulationAfter ?? null,
        runIds: piping.runOrder.filter((runId) => piping.runs[runId]?.lineId === move.line.id),
      };
    });
    const runIds = [...lines.flatMap((entry) => entry.runIds), ...runSpecs.map((entry) => entry.runId)];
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
    const data = { dryRun, lines, runSpecs, skipped, impact, changedParts, blocked, notes };
    const text = `${moves.length} line(s) and ${runMoves.length} spec-break run(s) (${new Set(runIds).size} run(s)): ${[
      ...lines.map((entry) => {
        const [before, after] = [entry.insulationBefore, entry.insulationAfter];
        const renumbered = entry.lineNumberAfter === entry.lineNumber ? '' : `, renumbered ${entry.lineNumber} -> ${entry.lineNumberAfter}`;
        const insulation =
          before === null || after === null || before.thicknessMm === after.thicknessMm
            ? ''
            : `, insulation ${before.thicknessMm} -> ${after.thicknessMm} mm`;
        return `${entry.lineNumber} r${entry.fromRevision} -> r${entry.toRevision}${entry.draft ? ' (draft, explicit)' : ''}${renumbered}${insulation}`;
      }),
      ...runMoves.map((move) => `${move.run.id} ${move.specId} r${move.from} -> r${move.to}`),
    ].join(', ')}; ${changedParts} part(s) change${blocked === null ? '' : `; BLOCKED at ${blocked.runId}: ${blocked.code}`}`;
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
