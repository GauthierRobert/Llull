import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { changed, noop } from '@core/commands/noop';
import { getPiping, withPiping } from '../model';
import { draftUsers } from '../specPinningMigration';

/**
 * @affects plant.piping.specPinning (set to 1); plant.piping.lines[].specRevision and runs[].specRevision of the users that rest on a draft newer than the approved revision (pinned to that draft); no run changes
 * @invariant geometry is preserved: a line or spec-break run that a newer draft drives (the semantics of a document saved before pinning) is pinned to that draft, so it derives with the same revision after the switch; recorded as a step, so replay reproduces it; a slice that already has the marker is a no-op
 * @failure none (an already adopted slice is a no-op)
 */
export const adoptSpecPinning = defineCommand({
  name: 'adopt_spec_pinning',
  description:
    'Switch a document saved before spec pinning to the current semantics. Until then an unpinned line derives with the NEWEST revision of its spec, drafts included, so editing or approving a spec re-derives it silently. ' +
    'This pins every line and spec-break run that rests on a draft newer than the newest approved revision TO THAT DRAFT (its derivation does not change) and turns pinning on: from then on a draft never drives a line next to an approved revision, ' +
    'approve_pipe_spec pins the users of the spec instead of re-deriving them, and check_piping marks lines out of date (RTE_SPEC_REVISION_STALE) until update_lines_to_spec moves them. ' +
    'load_document names the lines that need it. A recorded step: replay_history reproduces the switch. An already adopted document is a no-op. Returns data { lines [{ lineId, revision }], runs [{ runId, revision }] }.',
  params: z.object({}),
  run: (doc): CommandResult => {
    const piping = getPiping(doc);
    if (piping.specPinning === 1) return noop(doc, 'adopt_spec_pinning: spec pinning is already on; no-op.');
    const { lines, runs } = draftUsers(doc);
    const pinnedLines = Object.fromEntries(
      Object.entries(piping.lines).map(([id, line]) => {
        const hit = lines.find((entry) => entry.id === id);
        return [id, hit === undefined ? line : { ...line, specRevision: hit.revision }];
      }),
    );
    const pinnedRuns = Object.fromEntries(
      Object.entries(piping.runs).map(([id, run]) => {
        const hit = runs.find((entry) => entry.id === id);
        return [id, hit === undefined ? run : { ...run, specRevision: hit.revision }];
      }),
    );
    return {
      ...changed(
        withPiping(doc, { ...piping, specPinning: 1, lines: pinnedLines, runs: pinnedRuns }),
        `adopt_spec_pinning: spec pinning on; ${lines.length} line(s) and ${runs.length} spec-break run(s) pinned to the draft that drives them (${[...lines.map((entry) => `${entry.id} r${entry.revision}`), ...runs.map((entry) => `${entry.id} r${entry.revision}`)].join(', ') || 'none'}); no run changes.`,
        [...lines.map((entry) => entry.id), ...runs.map((entry) => entry.id)],
      ),
      data: {
        lines: lines.map((entry) => ({ lineId: entry.id, revision: entry.revision })),
        runs: runs.map((entry) => ({ runId: entry.id, revision: entry.revision })),
      },
    };
  },
});
