/** Reconciliation reducer (TR-SVC-09 transition table) and severity ranking (§5.4, VC-S3P-28). */
import { describe, expect, it } from 'vitest';
import { reconcileRecords } from '@aec/systems/interference/reconcile';
import { rankHits, recordKey, severityOf, type InterferenceHit, type RankedHit } from '@aec/systems/interference/severity';
import { DEFAULT_ASPECTS, type InterferenceRecord } from '@aec/systems/interference/model';

const hit = (
  a: string,
  b: string,
  kind: InterferenceHit['kind'] = 'overlap',
  aspects: InterferenceHit['aspects'] = ['physical', 'physical'],
): InterferenceHit => ({ pair: [a, b], aspects, kind });
const rank = (...hits: InterferenceHit[]): RankedHit[] => rankHits(hits, DEFAULT_ASPECTS);

describe('severity', () => {
  it('ranks required x required severe, distance clearance, any optional optional, any off nothing', () => {
    expect(severityOf(hit('a', 'b'), DEFAULT_ASPECTS)).toBe('severe');
    expect(severityOf(hit('a', 'b', 'distance'), DEFAULT_ASPECTS)).toBe('clearance');
    expect(severityOf(hit('a', 'b', 'overlap', ['physical', 'maintenance']), DEFAULT_ASPECTS)).toBe('optional');
    expect(severityOf(hit('a', 'b', 'overlap', ['physical', 'maintenance']), { ...DEFAULT_ASPECTS, maintenance: 'off' })).toBeNull();
    expect(severityOf(hit('a', 'b', 'distance'), { ...DEFAULT_ASPECTS, physical: 'optional' })).toBe('optional');
  });

  it('keeps one hit per pair at the highest severity, independent of input order', () => {
    const hits = [
      hit('a', 'b', 'overlap', ['physical', 'maintenance']),
      hit('a', 'b'),
      hit('a', 'b', 'distance'),
      hit('c', 'd', 'distance'),
    ];
    const forward = rank(...hits);
    expect(forward.map((entry) => [entry.key, entry.severity])).toEqual([
      ['a|b|physical/physical', 'severe'],
      ['c|d|physical/physical', 'clearance'],
    ]);
    expect(rank(...[...hits].reverse())).toEqual(forward);
  });

  it('skips a self pair and names records by sorted ids and aspects', () => {
    expect(rank(hit('a', 'a'))).toEqual([]);
    expect(recordKey(['a', 'b'], ['physical', 'insulation'])).toBe('a|b|physical/insulation');
  });
});

const record = (key: string, overrides: Partial<InterferenceRecord> = {}): InterferenceRecord => {
  const [a, b] = key.split('|') as [string, string];
  return {
    id: key,
    pair: [a, b],
    aspects: ['physical', 'physical'],
    severity: 'severe',
    state: 'new',
    action: 'undefined',
    firstStep: 1,
    lastStep: 1,
    ...overrides,
  };
};
const KEY = 'a|b|physical/physical';

describe('reconcileRecords', () => {
  it('found + absent -> new', () => {
    const result = reconcileRecords({}, rank(hit('a', 'b')), { mode: 'run', step: 1 });
    expect(result.counts).toEqual({ new: 1, kept: 0, resolved: 0 });
    expect(result.records[KEY]).toMatchObject({ state: 'new', action: 'undefined', firstStep: 1, lastStep: 1 });
  });

  it('found + new|kept -> kept with action, reason and first step preserved', () => {
    const before = { [KEY]: record(KEY, { state: 'new', action: 'none', reason: 'by design' }) };
    const result = reconcileRecords(before, rank(hit('a', 'b')), { mode: 'run', step: 2 });
    expect(result.counts).toEqual({ new: 0, kept: 1, resolved: 0 });
    expect(result.records[KEY]).toMatchObject({ state: 'kept', action: 'none', reason: 'by design', firstStep: 1, lastStep: 2 });
    const again = reconcileRecords(result.records, rank(hit('a', 'b')), { mode: 'run', step: 3 });
    expect(again.records[KEY]).toMatchObject({ state: 'kept', lastStep: 3 });
  });

  it('refreshes the severity of a kept record', () => {
    const before = { [KEY]: record(KEY, { severity: 'optional' }) };
    expect(reconcileRecords(before, rank(hit('a', 'b')), { mode: 'run', step: 2 }).records[KEY]?.severity).toBe('severe');
  });

  it('not found + new|kept -> resolved with its last step; resolved stays resolved', () => {
    const before = { [KEY]: record(KEY, { state: 'kept', lastStep: 4 }) };
    const result = reconcileRecords(before, [], { mode: 'run', step: 5 });
    expect(result.counts).toEqual({ new: 0, kept: 0, resolved: 1 });
    expect(result.records[KEY]).toMatchObject({ state: 'resolved', lastStep: 4 });
    const later = reconcileRecords(result.records, [], { mode: 'run', step: 6 });
    expect(later.counts).toEqual({ new: 0, kept: 0, resolved: 0 });
    expect(later.records[KEY]).toBe(result.records[KEY]);
  });

  it('found again after resolved -> new with the action reset', () => {
    const before = { [KEY]: record(KEY, { state: 'resolved', action: 'none', reason: 'old', firstStep: 1, lastStep: 2 }) };
    const result = reconcileRecords(before, rank(hit('a', 'b')), { mode: 'run', step: 7 });
    expect(result.counts).toEqual({ new: 1, kept: 0, resolved: 0 });
    expect(result.records[KEY]).toEqual(record(KEY, { state: 'new', firstStep: 7, lastStep: 7 }));
  });

  it('a scoped run resolves only records of objects in scope', () => {
    const before = { [KEY]: record(KEY), ['c|d|physical/physical']: record('c|d|physical/physical') };
    const result = reconcileRecords(before, [], { mode: 'run', step: 2, scope: new Set(['c']) });
    expect(result.records[KEY]?.state).toBe('new');
    expect(result.records['c|d|physical/physical']?.state).toBe('resolved');
  });

  it('a local pass only adds new records and never touches existing ones', () => {
    const before = { [KEY]: record(KEY, { state: 'kept', action: 'edit' }), ['x|y|physical/physical']: record('x|y|physical/physical') };
    const result = reconcileRecords(before, rank(hit('a', 'b'), hit('e', 'f')), { mode: 'local', step: 3 });
    expect(result.counts).toEqual({ new: 1, kept: 0, resolved: 0 });
    expect(result.records[KEY]).toBe(before[KEY]);
    expect(result.records['x|y|physical/physical']?.state).toBe('new');
    expect(result.touched).toEqual(['e|f|physical/physical']);
  });

  it('never mutates its input and orders touched records severity first', () => {
    const before = { [KEY]: record(KEY, { state: 'kept' }) };
    const snapshot = structuredClone(before);
    const result = reconcileRecords(before, rank(hit('c', 'd', 'distance'), hit('e', 'f')), { mode: 'run', step: 2 });
    expect(before).toEqual(snapshot);
    expect(result.touched).toEqual([KEY, 'e|f|physical/physical', 'c|d|physical/physical']);
  });
});
