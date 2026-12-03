/**
 * Documents saved before the spec-pinning semantics (`PipingModel.specPinning`) keep their derivation: a slice without the marker derives an unpinned line with the NEWEST
 * revision of its spec, drafts included. `adopt_spec_pinning` (a recorded command, so replay reproduces it) pins the lines and spec-break runs that rest on a draft newer than
 * the newest approved revision TO that draft and sets the marker; `draftUsers` finds them, `legacyDraftWarnings` tells the user on load.
 * @invariant pure; reads `plant.spec` and `plant.piping` only
 */

import type { CadDocument } from '@core/model/types';
import { latestApproved, latestSpec } from '../spec/store';
import { getPiping } from './model';

/** The draft revision a legacy line / run of spec `specId` is derived with when it is newer than the newest approved revision, else undefined. */
export function drivingDraft(doc: Pick<CadDocument, 'plant'>, specId: string): number | undefined {
  const newest = latestSpec(doc, specId);
  const approved = latestApproved(doc, specId);
  return newest !== undefined && newest.status === 'draft' && approved !== undefined && newest.revision > approved.revision
    ? newest.revision
    : undefined;
}

/** Unpinned lines and spec-break runs of `doc` that rest on a newer draft, with the draft revision. */
export function draftUsers(doc: CadDocument): {
  lines: Array<{ id: string; revision: number }>;
  runs: Array<{ id: string; revision: number }>;
} {
  const piping = getPiping(doc);
  const lines = piping.lineOrder.flatMap((id) => {
    const line = piping.lines[id];
    const revision = line === undefined || line.specRevision !== undefined ? undefined : drivingDraft(doc, line.spec);
    return revision === undefined ? [] : [{ id, revision }];
  });
  const runs = piping.runOrder.flatMap((id) => {
    const run = piping.runs[id];
    const revision = run?.spec === undefined || run.specRevision !== undefined ? undefined : drivingDraft(doc, run.spec);
    return revision === undefined ? [] : [{ id, revision }];
  });
  return { lines, runs };
}

/** The load warning of a document without the marker whose lines or spec-break runs rest on a draft newer than the approved revision (empty otherwise). */
export function legacyDraftWarnings(doc: CadDocument): string[] {
  if (getPiping(doc).specPinning === 1) return [];
  const { lines, runs } = draftUsers(doc);
  return lines.length + runs.length === 0
    ? []
    : [
        `piping: ${lines.length} line(s) and ${runs.length} spec-break run(s) are derived with a DRAFT spec revision newer than the approved one (saved before spec pinning: a newer revision drives them); adopt_spec_pinning pins them to that draft and turns pinning on (approving a spec then no longer re-derives lines)`,
      ];
}
