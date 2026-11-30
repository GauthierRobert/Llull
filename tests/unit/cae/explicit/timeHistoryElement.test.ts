/** add_time_history kind element (EXP-TH-c): per-shell resultants, von Mises and plastic strain: request, refusals, job wiring, units, series, paging, slice. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { ExplicitSpec } from '@core/model/explicit';
import type { CadDocument } from '@core/model/types';
import { buildExplicitArtifact, buildExplicitJob, type ExplicitJob } from '@cae/index';
import { parseHistorySeries } from '@cae/explicit/historyArtifact';
import { historyUnit } from '@cae/explicit/historyJob';
import { explicitErrors } from '@cae/explicit/model';
import { artifactStore, code, contextWith, data, must, shellContactModel } from './support';

const fixture = shellContactModel();
const { analysisId } = fixture;
const specOf = (doc: CadDocument): ExplicitSpec | undefined => doc.analysis?.cases[analysisId]?.explicit;
const quantities = ['membrane_force', 'bending_moment', 'von_mises', 'plastic_strain'];
/** The plate is 50 x 50 x 2 mm at [-20, 30]^2, z in [-10, -8], meshed 10 x 10 shells (cell 5): its mid-surface is z = -9. */
const byPoints = {
  analysisId,
  name: 'plate_elements',
  kind: 'element',
  partId: fixture.plateId,
  pointsNear: [
    [-19, -19, -9],
    [29, 29, -9],
    [-19, -19, 0],
  ],
  quantities,
};
const byIds = { ...byPoints, pointsNear: undefined, name: 'by_index', elementIds: [0, 3, 99] };
const refused = (extra: Record<string, unknown>, doc: CadDocument = fixture.shelled): string | undefined => {
  const result = execute(doc, 'add_time_history', { ...byPoints, ...extra });
  expect(result.document).toBe(doc);
  expect(result.affected).toEqual([]);
  return code(result);
};
const jobOf = (doc: CadDocument): ExplicitJob => {
  const built = buildExplicitJob(doc, analysisId, null);
  if (!built.ok) throw new Error(built.message);
  return built.job;
};

describe('add_time_history kind element', () => {
  it('stores a pointsNear request purely and resolves each point to the nearest shell centroid (repeats dropped) at job build', () => {
    const before = structuredClone(fixture.shelled);
    const added = must(fixture.shelled, 'add_time_history', byPoints);
    expect(fixture.shelled).toEqual(before);
    expect(specOf(added.document)?.timeHistories?.[added.affected[1] ?? '']).toEqual({
      name: 'plate_elements',
      kind: 'element',
      target: { entityId: fixture.plateId, pointsNear: byPoints.pointsNear },
      quantities,
    });
    const parts = [fixture.barId, fixture.plateId].sort();
    // shell 0 is the corner cell at the box minimum, shell 99 the opposite corner; the third point (z = 0) still lands on shell 0 (repeat dropped)
    expect(jobOf(added.document).timeHistories).toMatchObject([
      { kind: 'element', part: parts.indexOf(fixture.plateId), elements: [0, 99], points: 2, quantities },
    ]);
    expect(explicitErrors(JSON.parse(JSON.stringify(added.document)) as Record<string, unknown>)).toEqual([]);
  });

  it('stores elementIds with the shell grid and refuses the job once the mesh changed', () => {
    const added = must(fixture.shelled, 'add_time_history', { ...byIds, elementIds: [0, 3, 99] });
    expect(specOf(added.document)?.timeHistories?.[added.affected[1] ?? '']).toMatchObject({ elementIds: [0, 3, 99], grid: [10, 10] });
    expect(jobOf(added.document).timeHistories).toMatchObject([{ kind: 'element', elements: [0, 3, 99] }]);
    const remeshed = { document: structuredClone(added.document) };
    const spec = specOf(remeshed.document) as { mesh: { kind: string; size: number } } | undefined;
    if (spec === undefined) throw new Error('no spec');
    spec.mesh = { kind: 'structured_hex', size: 10 };
    const built = buildExplicitJob(remeshed.document, analysisId, null);
    expect(built).toMatchObject({ ok: false, code: 'EXP_TIME_HISTORY_INVALID' });
    expect(built.ok ? '' : built.message).toContain('the mesh of');
    expect(built.ok ? '' : built.message).toContain('(was 10×10, now 5×5): re-add the history');
  });

  it('refuses without a change: solid part, missing / both / repeated / over-cap / outside lists, foreign params, wrong quantities', () => {
    expect(refused({ partId: fixture.barId })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ partId: 'ghost' })).toBe('EXP_TARGET_NOT_IN_CASE');
    expect(refused({ partId: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ pointsNear: undefined })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ elementIds: [1] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ pointsNear: [] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ pointsNear: undefined, elementIds: [2, 2] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ pointsNear: undefined, elementIds: [100] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ pointsNear: undefined, elementIds: Array.from({ length: 17 }, (_, index) => index) })).toBe(
      'EXP_TIME_HISTORY_TOO_MANY_ELEMENTS',
    );
    expect(refused({ pointsNear: Array.from({ length: 17 }, () => [0, 0, -9]) })).toBe('EXP_TIME_HISTORY_TOO_MANY_ELEMENTS');
    expect(refused({ quantities: ['von_mises_max'] })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ contactId: fixture.contactId })).toBe('EXP_TIME_HISTORY_INVALID');
    expect(refused({ kind: 'part', quantities: ['mass'] })).toBe('EXP_TIME_HISTORY_INVALID');
    const rejected = execute(fixture.shelled, 'add_time_history', { ...byPoints, pointsNear: undefined, elementIds: [-1] });
    expect(rejected.document).toBe(fixture.shelled);
    expect(rejected.summary).toContain('rejected');
    const sixteen = must(fixture.shelled, 'add_time_history', { ...byPoints, pointsNear: Array.from({ length: 16 }, () => [0, 0, -9]) });
    expect(specOf(sixteen.document)?.timeHistoryOrder).toHaveLength(1);
  });

  it('fails the job for an element outside the part and blocks un-shelling; the slice rejects malformed requests', () => {
    const added = must(fixture.shelled, 'add_time_history', { ...byIds, elementIds: [0, 3] });
    const big = structuredClone(added.document);
    const entry = Object.values(specOf(big)?.timeHistories ?? {})[0];
    if (entry === undefined) throw new Error('no history');
    (entry as { elementIds: readonly number[] }).elementIds = [10_000];
    expect(buildExplicitJob(big, analysisId, null)).toMatchObject({ ok: false, code: 'EXP_TIME_HISTORY_INVALID' });
    const cleared = execute(added.document, 'set_explicit_shell', { analysisId, entityId: fixture.plateId, shell: false });
    expect(code(cleared)).toBe('EXP_TIME_HISTORY_INVALID');
    expect(cleared.document).toBe(added.document);
    const mutate = (change: (history: Record<string, unknown>) => void, doc: CadDocument = added.document): string[] => {
      const raw = JSON.parse(JSON.stringify(doc)) as { analysis: { cases: Record<string, { explicit: Record<string, unknown> }> } };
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
    expect(mutate((history) => delete history['grid'])).toHaveLength(1);
    expect(mutate((history) => (history['grid'] = [0, 3]))).toHaveLength(1);
    expect(mutate((history) => (history['target'] = { entityId: fixture.barId }))).toHaveLength(1);
    expect(mutate((history) => (history['kind'] = 'part'))).toHaveLength(1);
    const points = must(fixture.shelled, 'add_time_history', byPoints).document;
    const withPoints = (change: (target: Record<string, unknown>) => void) => (history: Record<string, unknown>) =>
      change(history['target'] as Record<string, unknown>);
    expect(
      mutate(
        withPoints((target) => (target['pointsNear'] = [])),
        points,
      ),
    ).toHaveLength(1);
    expect(
      mutate(
        withPoints((target) => (target['pointsNear'] = [[1, 2]])),
        points,
      ),
    ).toHaveLength(1);
    expect(
      mutate(
        withPoints((target) => delete target['pointsNear']),
        points,
      ),
    ).toHaveLength(1);
    expect(mutate((history) => (history['grid'] = [2, 2]), points)).toHaveLength(1);
  });

  it('refuses a shell point count different from the other shell parts of the case', () => {
    const second = must(fixture.shelled, 'add_box', { size: [40, 40, 1], position: [100, 100, 0], anchor: 'min' });
    const secondId = second.affected[0] ?? '';
    const joined = must(second.document, 'set_part_idealization', { analysisId, entityId: secondId }).document;
    const refusedPoints = execute(joined, 'set_explicit_shell', { analysisId, entityId: secondId, shell: true, points: 3 });
    expect(code(refusedPoints)).toBe('EXP_SHELL_INVALID');
    expect(refusedPoints.document).toBe(joined);
    expect(refusedPoints.summary).toContain('share one thickness point count');
    expect(specOf(must(joined, 'set_explicit_shell', { analysisId, entityId: secondId, shell: true }).document)?.shells).toMatchObject({
      [secondId]: { points: 2 },
    });
  });
});

describe('element series', () => {
  const units = { length: 'mm', stress: 'MPa', energy: 'mJ', force: 'N' };
  it('names the units in both systems', () => {
    expect(quantities.map((name) => historyUnit(name, units))).toEqual(['N/mm', 'N', 'MPa', '-']);
    expect(quantities.map((name) => historyUnit(name, { length: 'm', stress: 'Pa', energy: 'J', force: 'N' }))).toEqual([
      'N/m',
      'N',
      'Pa',
      '-',
    ]);
  });

  const request = {
    id: 'th-1.0',
    name: 'plate_elements',
    kind: 'element' as const,
    elements: [0, 3, 5],
    points: 2,
    quantities: ['membrane_force', 'von_mises'],
  };
  const text = (quantity: string, components: number): string =>
    JSON.stringify({
      version: 1,
      series: [{ name: 'plate_elements', quantity, components, times: [0, 1], values: Array(2 * components).fill(1) }],
    });

  it('parses series of exactly listed shells x numbers per shell and rejects any other width (hostile reader)', () => {
    expect(parseHistorySeries(text('membrane_force', 9), [request], units)).toMatchObject([{ id: 'th-1.0', components: 9, unit: 'N/mm' }]);
    expect(parseHistorySeries(text('von_mises', 12), [request], units)).toMatchObject([{ components: 12 }]);
    for (const [quantity, width] of [
      ['membrane_force', 4],
      ['membrane_force', 10],
      ['von_mises', 13],
      ['membrane_force', 0],
      ['membrane_force', 129],
    ] as const)
      expect(typeof parseHistorySeries(text(quantity, width), [request], units)).toBe('string');
    const node = { id: 'th-1.1', name: 'n', kind: 'node' as const, quantities: ['velocity', 'mass'] };
    const series = (quantity: string, components: number): string =>
      JSON.stringify({ version: 1, series: [{ name: 'n', quantity, components, times: [0], values: Array(components).fill(0) }] });
    expect(typeof parseHistorySeries(series('velocity', 1), [node], units)).toBe('string');
    expect(typeof parseHistorySeries(series('mass', 3), [node], units)).toBe('string');
    expect(typeof parseHistorySeries(series('velocity', 3), [node], units)).toBe('object');
  });

  it('pages a wide series by the number cap: 16 shells x von Mises at 5 points = 112 numbers, 53 samples a call', () => {
    const five = must(fixture.shelled, 'set_explicit_shell', { analysisId, entityId: fixture.plateId, shell: true, points: 5 }).document;
    const added = must(five, 'add_time_history', {
      ...byPoints,
      pointsNear: Array.from({ length: 16 }, (_, k) => [-17.5 + 10 * (k % 4), -17.5 + 10 * Math.floor(k / 4), -9]),
      quantities: ['von_mises'],
    });
    const job = jobOf(added.document);
    const request16 = job.timeHistories[0];
    expect(request16).toMatchObject({ points: 5 });
    expect(request16?.elements).toHaveLength(16);
    const samples = 120;
    const times = Array.from({ length: samples }, (_, k) => (k + 1) * 1e-6);
    const historiesText = JSON.stringify({
      version: 1,
      series: [
        {
          name: 'plate_elements',
          quantity: 'von_mises',
          components: 112,
          times,
          values: times.flatMap((_, k) => Array.from({ length: 112 }, (__, c) => k + c / 1000)),
        },
      ],
    });
    const elements = job.mesh.hex8.length / 8 + job.mesh.shell4.length / 4;
    const resultText = JSON.stringify({
      version: 1,
      termination: 'normal',
      message: '',
      cycles: 5,
      finalTime: 1.6e-4,
      minTimeStep: 3e-7,
      initialMass: 1.57e-4,
      addedMass: 0,
      device: 'cpu',
      deterministic: true,
      energy: [
        [0, 7.85, 0, 0, 0, 0, 0],
        [1.6e-4, 7.85, 0, 0, 0, 0, 0],
      ],
      walls: [{ name: 'anvil', t: [1e-6], force: [1] }],
    });
    const artifact = buildExplicitArtifact(job, resultText, new Float64Array(7 * elements), '0.1.0', historiesText);
    if (typeof artifact === 'string') throw new Error(artifact);
    const store = artifactStore();
    const ctx = contextWith(store.port);
    const recorded = must(added.document, 'record_explicit_results', { analysisId, artifactHash: store.put(artifact) }, ctx).document;
    type Page = {
      pointsNear: number[][];
      series: { components: number; perElement: number; total: number; offset: number; t: number[]; values: number[][] }[];
    };
    const first = data<Page>(execute(recorded, 'explicit_time_history', { analysisId, history: 'plate_elements', limit: 2000 }, ctx));
    expect(first.pointsNear).toHaveLength(16);
    expect(first.series[0]).toMatchObject({ components: 112, perElement: 7, total: samples, offset: 0 });
    expect(first.series[0]?.t).toHaveLength(53);
    expect(first.series[0]?.values[0]).toHaveLength(112);
    const next = data<Page>(
      execute(recorded, 'explicit_time_history', { analysisId, history: 'plate_elements', offset: 53, limit: 2000 }, ctx),
    );
    expect(next.series[0]).toMatchObject({ total: samples, offset: 53 });
    expect(next.series[0]?.t[0]).toBeCloseTo(54e-6, 12);
    expect(next.series[0]?.values[0]?.[0]).toBeCloseTo(53, 9);
  });
});
