/**
 * Migration of a piping slice saved before the spec-pinning semantics (`PipingModel.specPinning`): there a draft revision newer than the newest approved one DROVE every line of
 * its spec, so a line that rests on such a draft is pinned to it and keeps its derivation (`update_lines_to_spec` moves it). Lines without such a draft are unchanged.
 * @invariant pure; a slice that already has the marker is returned as it is
 */

import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { latestApproved, specRevisions } from '../spec/store';
import { getPiping } from './model';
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

/** The load warnings of a document whose lines or spec-break runs are derived with a draft spec revision newer than the newest approved one (a legacy file migrated on load, or an explicit choice). */
export function draftPinWarnings(doc: CadDocument): string[] {
  const piping = getPiping(doc);
  const onDraft = (specId: string, pin: number | undefined): boolean => {
    const revisions = specRevisions(doc, specId) ?? [];
    const approved = latestApproved(doc, specId)?.revision;
    return (
      pin !== undefined &&
      approved !== undefined &&
      pin > approved &&
      revisions.some((spec) => spec.revision === pin && spec.status === 'draft')
    );
  };
  const lines = piping.lineOrder.flatMap((id) => {
    const line = piping.lines[id];
    return line !== undefined && onDraft(line.spec, line.specRevision) ? [`${line.lineNumber} (${line.spec} r${line.specRevision})`] : [];
  });
  const runs = piping.runOrder.flatMap((id) => {
    const run = piping.runs[id];
    return run?.spec !== undefined && onDraft(run.spec, run.specRevision) ? [`${id} (${run.spec} r${run.specRevision})`] : [];
  });
  return lines.length + runs.length === 0
    ? []
    : [
        `piping: ${lines.length} line(s) and ${runs.length} spec-break run(s) are derived with a DRAFT spec revision newer than the approved one (${[...lines, ...runs].join(', ')}); a file saved before spec pinning keeps its derivation this way: approve the draft or move them with update_lines_to_spec { lineIds, revision }`,
      ];
}
