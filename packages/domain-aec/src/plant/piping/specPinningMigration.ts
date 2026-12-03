/**
 * Migration of a piping slice saved before the spec-pinning semantics (`PipingModel.specPinning`): there a draft revision newer than the newest approved one DROVE every line of
 * its spec, so a line that rests on such a draft is pinned to it and keeps its derivation (`update_lines_to_spec` moves it). Lines without such a draft are unchanged.
 * @invariant pure; a slice that already has the marker is returned as it is
 */

import { isRecord } from '@lib/isRecord';
import type { PipeLine, PipeRun, PipingModel } from '@aec/plant/types';

interface Revision {
  readonly revision: number;
  readonly status: string;
}

/** The revision a legacy line / run of spec `specId` was derived with when that is a draft newer than the newest approved revision, else undefined. */
function draftDriving(rawSpec: unknown, specId: string): number | undefined {
  const specs = isRecord(rawSpec) ? rawSpec['specs'] : undefined;
  const list = isRecord(specs) && Object.hasOwn(specs, specId) ? specs[specId] : undefined;
  if (!Array.isArray(list)) return undefined;
  const revisions = list.filter(
    (item): item is Revision => isRecord(item) && typeof item['revision'] === 'number' && typeof item['status'] === 'string',
  );
  const approved = revisions.filter((item) => item.status === 'approved').map((item) => item.revision);
  const newest = revisions.at(-1);
  const newestApproved = approved.at(-1);
  return newest !== undefined && newest.status === 'draft' && newestApproved !== undefined && newest.revision > newestApproved
    ? newest.revision
    : undefined;
}

/** `piping` with the marker set; its unpinned lines and spec-break runs that rest on a newer draft pinned to it. */
export function migrateSpecPinning(piping: PipingModel, rawSpec: unknown): PipingModel {
  if (piping.specPinning === 1) return piping;
  const lines: Record<string, PipeLine> = {};
  for (const [id, line] of Object.entries(piping.lines)) {
    const pin = line.specRevision === undefined ? draftDriving(rawSpec, line.spec) : undefined;
    lines[id] = pin === undefined ? line : { ...line, specRevision: pin };
  }
  const runs: Record<string, PipeRun> = {};
  for (const [id, run] of Object.entries(piping.runs)) {
    const pin = run.spec !== undefined && run.specRevision === undefined ? draftDriving(rawSpec, run.spec) : undefined;
    runs[id] = pin === undefined ? run : { ...run, specRevision: pin };
  }
  return { ...piping, specPinning: 1, lines, runs };
}
