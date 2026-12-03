/**
 * What approving a spec revision does to the routed pipe that uses the spec (S3P-MDL-05 / S3P-REF-03): lines and spec-break runs without a pin are pinned to the revision
 * they were derived with, so the newer revision never re-derives them silently; whatever stays below the new revision is listed as out of date.
 * @invariant pure; a document with a single revision pins nothing (the effective revision before and after is the same one); `pinning` false (an approval of an older
 *   document replayed from its ledger) pins nothing
 */

import type { CadDocument } from '@core/model/types';
import { getPiping, withPiping } from '../../piping/model';
import { effectiveSpec } from '../store';

export interface StaleLine {
  readonly lineId: string;
  readonly lineNumber: string;
  readonly pinnedRevision: number;
  readonly runIds: readonly string[];
}

export interface StaleRunSpec {
  readonly runId: string;
  readonly lineId: string;
  readonly pinnedRevision: number;
}

export interface Pinned {
  readonly document: CadDocument;
  readonly staleLines: readonly StaleLine[];
  readonly staleRunSpecs: readonly StaleRunSpec[];
  /** Ids of every run that is out of date: the runs of a stale line and the stale spec-break runs, once each, in run order. */
  readonly staleRuns: readonly string[];
}

/** `doc` (before approving `revision` of `specId`) with the unpinned users of the spec pinned to the revision they use, and the users left behind. */
export function pinSpecUsers(doc: CadDocument, specId: string, revision: number, pinning: boolean): Pinned {
  const before = effectiveSpec(doc, specId)?.revision;
  const piping = getPiping(doc);
  const pin = pinning && before !== undefined && before !== revision ? before : undefined;
  const lines = Object.fromEntries(
    Object.entries(piping.lines).map(([id, line]) => [
      id,
      pin !== undefined && line.spec === specId && line.specRevision === undefined ? { ...line, specRevision: pin } : line,
    ]),
  );
  const runs = Object.fromEntries(
    Object.entries(piping.runs).map(([id, run]) => [
      id,
      pin !== undefined && run.spec === specId && run.specRevision === undefined ? { ...run, specRevision: pin } : run,
    ]),
  );
  const document = pin === undefined ? doc : withPiping(doc, { ...piping, lines, runs });
  const staleLines = piping.lineOrder.flatMap((id) => {
    const line = lines[id];
    const pinned = line === undefined ? undefined : (line.specRevision ?? revision);
    return line?.spec === specId && pinned !== undefined && pinned < revision
      ? [
          {
            lineId: id,
            lineNumber: line.lineNumber,
            pinnedRevision: pinned,
            runIds: piping.runOrder.filter((runId) => piping.runs[runId]?.lineId === id),
          },
        ]
      : [];
  });
  const staleRunSpecs = piping.runOrder.flatMap((id) => {
    const run = runs[id];
    const pinned = run === undefined ? undefined : (run.specRevision ?? revision);
    return run?.spec === specId && pinned !== undefined && pinned < revision
      ? [{ runId: id, lineId: run.lineId, pinnedRevision: pinned }]
      : [];
  });
  const stale = new Set([...staleLines.flatMap((entry) => entry.runIds), ...staleRunSpecs.map((entry) => entry.runId)]);
  return { document, staleLines, staleRunSpecs, staleRuns: piping.runOrder.filter((id) => stale.has(id)) };
}
