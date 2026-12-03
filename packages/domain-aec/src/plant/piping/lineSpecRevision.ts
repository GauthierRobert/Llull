/**
 * Which spec revision a routed line is derived with and whether it is out of date (S3P-MDL-05, S3P-REF-03: Synchronize Model with Catalog, mark / update).
 * A line is pinned to a revision by `approve_pipe_spec` (a newer approved revision never re-derives it silently); it is out of date while its pin is below the
 * newest approved revision of its spec.
 * @invariant pure: reads `plant.spec` and the line only
 */

import type { CadDocument } from '@core/model/types';
import type { PipeLine, PipeRun } from '@aec/plant/types';
import { effectiveSpec, latestApproved } from '../spec/store';

export interface LineStaleness {
  readonly lineId: string;
  readonly lineNumber: string;
  readonly specId: string;
  /** The revision the line is derived with. */
  readonly pinnedRevision: number;
  /** The newest approved revision of the spec. */
  readonly currentRevision: number;
}

/** The revision `line` is derived with, or undefined when its spec is missing. */
export const derivedRevision = (doc: Pick<CadDocument, 'plant'>, line: Pick<PipeLine, 'spec' | 'specRevision'>): number | undefined =>
  line.specRevision ?? effectiveSpec(doc, line.spec)?.revision;

/** The staleness of `line`, or null when it is derived with the newest approved revision (or its spec has none). */
export function lineStaleness(doc: Pick<CadDocument, 'plant'>, line: PipeLine): LineStaleness | null {
  const current = latestApproved(doc, line.spec)?.revision;
  const pinned = derivedRevision(doc, line);
  return current === undefined || pinned === undefined || pinned >= current
    ? null
    : { lineId: line.id, lineNumber: line.lineNumber, specId: line.spec, pinnedRevision: pinned, currentRevision: current };
}

/** The spec revision a spec break of `run` is derived with: its pin, else the effective revision of its spec; undefined for a run without a spec break. */
export const runDerivedRevision = (doc: Pick<CadDocument, 'plant'>, run: Pick<PipeRun, 'spec' | 'specRevision'>): number | undefined =>
  run.spec === undefined ? undefined : (run.specRevision ?? effectiveSpec(doc, run.spec)?.revision);

/** The staleness of a spec break of `run` (its own spec pinned below the newest approved revision), or null. */
export function runStaleness(doc: Pick<CadDocument, 'plant'>, run: PipeRun): Omit<LineStaleness, 'lineNumber'> | null {
  if (run.spec === undefined) return null;
  const current = latestApproved(doc, run.spec)?.revision;
  const pinned = runDerivedRevision(doc, run);
  return current === undefined || pinned === undefined || pinned >= current
    ? null
    : { lineId: run.lineId, specId: run.spec, pinnedRevision: pinned, currentRevision: current };
}
