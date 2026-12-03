/**
 * The moves `update_lines_to_spec` makes (S3P-MDL-05): a line (and each of its spec-break runs) goes to the newest approved revision of its spec, or a line goes to an explicit
 * revision. A move to the newest approved revision removes the pin (the line follows it again); any other target is pinned.
 * @invariant pure; a line or run already derived with its target is not moved
 */

import type { CadDocument } from '@core/model/types';
import type { PipeLine, PipeRun } from '@aec/plant/types';
import { findSpec, latestApproved } from '../spec/store';
import { rereadRequest, resolveInsulation } from './insulation';
import { derivedRevision, runDerivedRevision } from './lineSpecRevision';
import { lineNumberTemplate, renderLineNumber } from './lineNumber';
import { getPiping, withPiping } from './model';
import { createSpecLookup, isMiss } from './specLookup';

export interface Move {
  readonly line: PipeLine;
  readonly from: number | null;
  readonly to: number;
  readonly draft: boolean;
}

export interface RunMove {
  readonly run: PipeRun;
  readonly specId: string;
  readonly from: number | null;
  readonly to: number;
}

export interface Plan {
  readonly moves: readonly Move[];
  readonly runMoves: readonly RunMove[];
  readonly skipped: readonly string[];
}

/** What a move does to the line besides the pin: its line number (it follows the template) and its spec-table insulation. */
export interface LineChange {
  readonly lineId: string;
  readonly lineNumberBefore: string;
  readonly lineNumberAfter: string;
  readonly insulationBefore: PipeLine['insulation'] | null;
  readonly insulationAfter: PipeLine['insulation'] | null;
}

export interface PlanFailure {
  readonly lineId: string;
  readonly lineNumber: string;
  readonly specId: string;
}

/** The moves for `lineIds`, or the line whose spec (revision) does not exist. */
export function planMoves(doc: CadDocument, lineIds: readonly string[], revision: number | undefined): Plan | PlanFailure {
  const piping = getPiping(doc);
  const moves: Move[] = [];
  const runMoves: RunMove[] = [];
  const skipped: string[] = [];
  for (const id of lineIds) {
    const line = piping.lines[id];
    if (line === undefined) continue;
    const target = revision === undefined ? latestApproved(doc, line.spec) : findSpec(doc, line.spec, revision);
    if (target === undefined && revision !== undefined) return { lineId: line.id, lineNumber: line.lineNumber, specId: line.spec };
    const from = derivedRevision(doc, line) ?? null;
    const before = moves.length + runMoves.length;
    // Without an explicit revision a line moves FORWARD only, to the newest approved revision: a pin on a newer draft (an explicit choice) is left alone.
    const forward = target !== undefined && (revision === undefined ? from === null || from < target.revision : from !== target.revision);
    if (target !== undefined && forward) moves.push({ line, from, to: target.revision, draft: target.status === 'draft' });
    for (const runId of piping.runOrder) {
      const run = piping.runs[runId];
      if (run === undefined || run.lineId !== id || run.spec === undefined || revision !== undefined) continue;
      const newest = latestApproved(doc, run.spec)?.revision;
      const was = runDerivedRevision(doc, run) ?? null;
      if (newest !== undefined && (was === null || was < newest)) runMoves.push({ run, specId: run.spec, from: was, to: newest });
    }
    if (moves.length + runMoves.length === before) skipped.push(id);
  }
  return { moves, runMoves, skipped };
}

/** `line` derived with revision `to`: no pin when that is the newest approved revision, else pinned; spec-table insulation read again (a note when it cannot be). */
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

/** `doc` with every move applied (pins changed, insulation re-read); the document keeps its derived entities until the caller re-derives. */
export function applyMoves(doc: CadDocument, plan: Plan): { document: CadDocument; notes: string[]; changes: LineChange[] } {
  const notes: string[] = [];
  const changes: LineChange[] = [];
  const withLines = plan.moves.reduce((working, move) => {
    const moved = movedLine(working, move.line, move.to);
    if (moved.note !== null) notes.push(moved.note);
    changes.push({
      lineId: move.line.id,
      lineNumberBefore: move.line.lineNumber,
      lineNumberAfter: moved.line.lineNumber,
      insulationBefore: move.line.insulation ?? null,
      insulationAfter: moved.line.insulation ?? null,
    });
    return withPiping(working, { ...getPiping(working), lines: { ...getPiping(working).lines, [move.line.id]: moved.line } });
  }, doc);
  const document = plan.runMoves.reduce((working, move) => {
    const { specRevision: _pin, ...rest } = move.run;
    const run: PipeRun = latestApproved(working, move.specId)?.revision === move.to ? rest : { ...rest, specRevision: move.to };
    return withPiping(working, { ...getPiping(working), runs: { ...getPiping(working).runs, [move.run.id]: run } });
  }, withLines);
  return { document, notes, changes };
}
