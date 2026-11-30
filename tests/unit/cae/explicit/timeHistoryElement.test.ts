/** add_time_history kind element (EXP-TH-c): per-shell resultants, von Mises and plastic strain: request, refusals, job wiring, units, series parsing, slice. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { ExplicitSpec } from '@core/model/explicit';
import type { CadDocument } from '@core/model/types';
import { buildExplicitJob } from '@cae/index';
import { parseHistorySeries } from '@cae/explicit/historyArtifact';
import { historyUnit } from '@cae/explicit/historyJob';
import { explicitErrors } from '@cae/explicit/model';
import { code, must, shellContactModel } from './support';

const fixture = shellContactModel();
const { analysisId } = fixture;
const specOf = (doc: CadDocument): ExplicitSpec | undefined => doc.analysis?.cases[analysisId]?.explicit;
const params = {
  analysisId,
  name: 'plate_elements',
  kind: 'element',
  partId: fixture.plateId,
  elementIds: [0, 3, 7],
  quantities: ['membrane_force', 'bending_moment', 'von_mises', 'plastic_strain'],
};
const refused = (extra: Record<string, unknown>, doc: CadDocument = fixture.shelled): string | undefined => {
  const result = execute(doc, 'add_time_history', { ...params, ...extra });
  expect(result.document).toBe(doc);
  expect(result.affected).toEqual([]);
  return code(result);
};

describe('add_time_history kind element', () => {
  it('stores the request purely, wires the part index and element list into the job and loads', () => {
    const before = structuredClone(fixture.shelled);
    const added = must(fixture.shelled, 'add_time_history', params);
    expect(fixture.shelled).toEqual(before);
    expect(specOf(added.document)?.timeHistories?.[added.affected[1] ?? '']).toEqual({
      name: 'plate_elements',
      kind: 'element',
      target: { entityId: fixture.plateId },
      elementIds: [0, 3, 7],
      quantities: params.quantities,
    });
    const built = buildExplicitJob(added.document, analysisId, null);
    if (!built.ok) throw new Error(built.message);
    const parts = [fixture.barId, fixture.plateId].sort();
    expect(built.job.timeHistories).toMatchObject([
      { kind: 'element', part: parts.indexOf(fixture.plateId), elements: [0, 3, 7], quantities: params.quantities },
    ]);
    expect(explicitErrors(JSON.parse(JSON.stringify(added.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('refuses without a change: solid part, missing / repeated / over-cap elements, foreign params, wrong quantities', () => {
    expect(refused({ partId: fixture.barId })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ partId: 'ghost' })).toBe('EXP_TARGET_NOT_IN_CASE');
    expect(refused({ partId: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ elementIds: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ elementIds: [] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ elementIds: [2, 2] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ elementIds: Array.from({ length: 17 }, (_, index) => index) })).toBe('EXP_TIME_HISTORY_TOO_MANY_ELEMENTS');
    expect(refused({ quantities: ['von_mises_max'] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ contactId: fixture.contactId })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ kind: 'part', quantities: ['mass'] })).toBe('EXP_TIME_HISTORY_INVALID');
    const rejected = execute(fixture.shelled, 'add_time_history', { ...params, elementIds: [-1] });
    expect(rejected.document).toBe(fixture.shelled);
    expect(rejected.summary).toContain('rejected');
    const sixteen = must(fixture.shelled, 'add_time_history', { ...params, elementIds: Array.from({ length: 16 }, (_, index) => index) });
    expect(specOf(sixteen.document)?.timeHistoryOrder).toHaveLength(1);
  });

  it('fails the job for an element outside the part and blocks un-shelling the part; the slice rejects malformed lists', () => {
    const added = must(fixture.shelled, 'add_time_history', params);
    const big = structuredClone(added.document);
    const entry = Object.values(specOf(big)?.timeHistories ?? {})[0];
    if (entry === undefined) throw new Error('no history');
    (entry as { elementIds: readonly number[] }).elementIds = [10_000];
    expect(buildExplicitJob(big, analysisId, null)).toMatchObject({ ok: false, code: 'EXP_TIME_HISTORY_INVALID' });
    const cleared = execute(added.document, 'set_explicit_shell', { analysisId, entityId: fixture.plateId, shell: false });
    expect(code(cleared)).toBe('EXP_TIME_HISTORY_INVALID');
    expect(cleared.document).toBe(added.document);
    const mutate = (change: (history: Record<string, unknown>) => void): string[] => {
      const raw = JSON.parse(JSON.stringify(added.document)) as {
        analysis: { cases: Record<string, { explicit: Record<string, unknown> }> };
      };
      const history = Object.values(
        raw.analysis.cases[analysisId]?.explicit['timeHistories'] as Record<string, Record<string, unknown>>,
      )[0];
      if (history === undefined) throw new Error('no history');
      change(history);
      return explicitErrors(raw as unknown as Record<string, unknown>);
    };
    expect(mutate((history) => (history['elementIds'] = []))).toHaveLength(1);
    expect(mutate((history) => (history['elementIds'] = [1, 1]))).toHaveLength(1);
    expect(mutate((history) => delete history['elementIds'])).toHaveLength(1);
    expect(mutate((history) => (history['target'] = { entityId: fixture.barId }))).toHaveLength(1);
    expect(mutate((history) => (history['kind'] = 'part'))).toHaveLength(1);
  });
});

describe('element series', () => {
  const units = { length: 'mm', stress: 'MPa', energy: 'mJ', force: 'N' };
  it('names the units in both systems', () => {
    expect(params.quantities.map((name) => historyUnit(name, units))).toEqual(['N/mm', 'N', 'MPa', '-']);
    expect(params.quantities.map((name) => historyUnit(name, { length: 'm', stress: 'Pa', energy: 'J', force: 'N' }))).toEqual([
      'N/m',
      'N',
      'Pa',
      '-',
    ]);
  });

  it('parses wide series (components = listed elements x numbers per element) and rejects an absurd width', () => {
    const request = { id: 'th-1.0', name: 'plate_elements', kind: 'element' as const, quantities: ['membrane_force'] };
    const text = (components: number): string =>
      JSON.stringify({
        version: 1,
        series: [{ name: 'plate_elements', quantity: 'membrane_force', components, times: [0, 1], values: Array(2 * components).fill(1) }],
      });
    const parsed = parseHistorySeries(text(9), [request], units);
    expect(parsed).toMatchObject([{ id: 'th-1.0', components: 9, unit: 'N/mm' }]);
    expect(typeof parseHistorySeries(text(129), [request], units)).toBe('string');
    expect(typeof parseHistorySeries(text(0), [request], units)).toBe('string');
  });
});
