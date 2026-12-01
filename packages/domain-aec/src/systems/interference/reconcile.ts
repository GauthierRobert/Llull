/**
 * Reconciliation of the stored interference records with the hits of a run (§5.4, TR-SVC-09): a pure reducer, no document access.
 * Transitions: found + (new | kept) -> kept (action and reason preserved); found + absent -> new; found + resolved -> new (action undefined again);
 * not found + (new | kept) in scope -> resolved (last step kept); not found + resolved -> resolved. A local pass only adds: it never resolves or re-keeps.
 */

import type { InterferenceRecord, InterferenceSeverity } from './model';
import { SEVERITIES } from './model';
import type { RankedHit } from './severity';

export interface ReconcileOptions {
  /** `run`: full transition table; `local`: only absent / resolved hits become new records, nothing else changes. */
  readonly mode: 'run' | 'local';
  /** Run ordinal stamped on records found now. */
  readonly step: number;
  /** Only records with an object in `scope` can resolve (undefined = every record). */
  readonly scope?: ReadonlySet<string> | undefined;
}

export interface Reconciled {
  readonly records: Readonly<Record<string, InterferenceRecord>>;
  readonly counts: { readonly new: number; readonly kept: number; readonly resolved: number };
  /** Keys of the records that are new, kept or resolved by this call, severity first. */
  readonly touched: readonly string[];
}

const rank = (severity: InterferenceSeverity): number => SEVERITIES.indexOf(severity);

/** The record a hit becomes when it is not carried over from `previous`. */
function freshRecord(hit: RankedHit, step: number): InterferenceRecord {
  return {
    id: hit.key,
    pair: hit.pair,
    aspects: hit.aspects,
    severity: hit.severity,
    state: 'new',
    action: 'undefined',
    firstStep: step,
    lastStep: step,
  };
}

/** The record of a hit found again in a run: state kept, action / reason / first step preserved, severity refreshed. */
function keptRecord(previous: InterferenceRecord, hit: RankedHit, step: number): InterferenceRecord {
  return { ...previous, severity: hit.severity, state: 'kept', lastStep: step };
}

/**
 * @invariant never mutates `previous`; `touched` is ordered (severity, key); an unchanged record keeps its object identity
 */
export function reconcileRecords(
  previous: Readonly<Record<string, InterferenceRecord>>,
  hits: readonly RankedHit[],
  options: ReconcileOptions,
): Reconciled {
  const next: Record<string, InterferenceRecord> = { ...previous };
  const counts = { new: 0, kept: 0, resolved: 0 };
  const touched: InterferenceRecord[] = [];
  const found = new Set<string>();
  for (const hit of hits) {
    found.add(hit.key);
    const before = previous[hit.key];
    if (before !== undefined && before.state !== 'resolved') {
      if (options.mode === 'local') continue;
      const kept = keptRecord(before, hit, options.step);
      next[hit.key] = kept;
      counts.kept++;
      touched.push(kept);
      continue;
    }
    const created = freshRecord(hit, options.step);
    next[hit.key] = created;
    counts.new++;
    touched.push(created);
  }
  if (options.mode === 'run') {
    for (const record of Object.values(previous)) {
      if (record.state === 'resolved' || found.has(record.id)) continue;
      if (options.scope !== undefined && !options.scope.has(record.pair[0]) && !options.scope.has(record.pair[1])) continue;
      const resolved: InterferenceRecord = { ...record, state: 'resolved' };
      next[record.id] = resolved;
      counts.resolved++;
      touched.push(resolved);
    }
  }
  touched.sort((x, y) => rank(x.severity) - rank(y.severity) || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return { records: next, counts, touched: touched.map((record) => record.id) };
}
