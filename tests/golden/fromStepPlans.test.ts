/**
 * Golden pins of the `$fromStep` plan binding (TR-SCN-03): plant plan SC-SCN-05 (fit_steel_member -> commit_asbuilt_extraction, native answer
 * scripted) and a synthetic core plan (measure_bounding_box -> add_box). The binding is resolved when the target step runs and the RESOLVED
 * params are recorded, so replay_history re-creates the same document without running the query again.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { createEmptyDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { normalize, normalizeGeometry } from './normalize';
import { registerCommands } from '@core/commands/commandTable';
import { defineCommand, z } from '@core/commands/schema';
import { fixturePort, KEY_A, opOk } from '../unit/scan/fixturePort';

interface Step {
  command: string;
  ok: boolean;
  summary: string;
  data?: unknown;
}

const PLAN = 'docs/plant/10-pointcloud-brownfield/validation/plans/sc-scn-05-steel-section.json';

/** The native answer for an IPE 300 along +y at z = 4 m (the STL-A beam of VC-SCN-23). */
const NATIVE_ANSWER = {
  axisDirection: [0, 1, 0],
  start: [5, 1, 4],
  end: [5, 3, 4],
  length: 2,
  pointsInRegion: 8000,
  sectionPoints: 1500,
  rms: 0.0008,
  threshold: { value: 0.003, source: '3 x noiseSigma', spacing: 0.01 },
  warnings: [],
  thickness: { tw: { value: 0.0071, residual: 0.0004, samples: 300 }, tf: { value: 0.0107, residual: 0.0005, samples: 900 }, reason: null },
  axisRefinement: { applied: true, deltaDeg: 0.4, faces: 8, facePoints: 6800, residual: 0.0006, reason: null },
  candidates: [
    {
      profile: 'IPE 300',
      score: 0.0008,
      rollDeg: 0,
      flipped: false,
      depthDirection: [1, 0, 0],
      widthDirection: [0, 0, 1],
      axisDirection: [0, 1, 0],
      h: 0.3004,
      b: 0.1502,
      centre: [5, 2, 4],
    },
  ],
};

describe('SC-SCN-05 steel section plan, golden', () => {
  it('commits the fitted extraction through $fromStep extractions.0.extraction; replay is identical', () => {
    const plan = JSON.parse(readFileSync(PLAN, 'utf8')) as { actions: { command: string; params: Record<string, unknown> }[] };
    // the scripted port knows the cloud by KEY_A and not by a source hash
    const actions = plan.actions.map((action) =>
      action.command === 'attach_point_cloud' ? { ...action, params: { assetKey: KEY_A, name: 'beam scan' } } : action,
    );
    const context = { ...defaultContext(), pointClouds: fixturePort([{ key: KEY_A, points: [[0, 0, 0]] }], () => opOk(NATIVE_ANSWER)) };
    const result = execute(createEmptyDocument(), 'build_project', { actions }, context);
    const data = result.data as { steps: Step[]; failedAt: number | null };
    expect(data.steps.filter((step) => !step.ok).map((step) => `${step.command}: ${step.summary}`)).toEqual([]);
    expect(data.failedAt).toBeNull();
    const commit = data.steps.find((step) => step.command === 'commit_asbuilt_extraction');
    expect(commit?.summary).toContain("IPE300, from 'IPE 300'");
    expect(JSON.stringify(result.document.featureHistory)).not.toContain('$fromStep');
    const members = Object.values(result.document.building?.elements ?? {}).filter((element) => element.category === 'member');
    expect(members).toHaveLength(1);
    expect(members[0]).toMatchObject({ profile: 'IPE300', role: 'beam', start: [5, 1, 4], end: [5, 3, 4] });
    const check = data.steps.at(-1)?.data;
    // the fixture cloud is not the unregistered STL-A import, so the review gate (not SCN_REGISTRATION_UNVERIFIED) flags the member
    expect(isRecord(check) && JSON.stringify(check)).toContain(`"${members[0]?.id}"`);
    expect(normalize(result.document)).toMatchSnapshot('document');
    const replayed = execute(result.document, 'replay_history', {}, context);
    expect(normalizeGeometry(replayed.document)).toEqual(normalizeGeometry(result.document));
    expect(replayed.document.building?.elements).toEqual(result.document.building?.elements);
  });
});

describe('synthetic $fromStep plan, golden', () => {
  it('sizes a second box from the first one measured box, replays without the query', () => {
    const actions = [
      { command: 'add_box', params: { size: [2, 3, 4], position: [10, 0, 0] }, as: 'first' },
      { command: 'measure_bounding_box', params: { entityId: '$first' }, as: 'bounds' },
      { command: 'add_box', params: { size: { $fromStep: 'bounds', path: 'size' }, position: { $fromStep: 'bounds', path: 'min' } } },
    ];
    const result = execute(createEmptyDocument(), 'build_project', { actions });
    expect((result.data as { failedAt: number | null }).failedAt).toBeNull();
    const [, second] = result.document.order.map((id) => result.document.entities[id]);
    expect(second).toMatchObject({ size: [2, 3, 4], position: [9, -1.5, -2] });
    expect(normalize(result.document)).toMatchSnapshot('document');
    const replayed = execute(result.document, 'replay_history', {});
    expect(normalizeGeometry(replayed.document)).toEqual(normalizeGeometry(result.document));
    expect(replayed.document.featureHistory.map((step) => step.params)).toEqual(result.document.featureHistory.map((step) => step.params));
  });
});

describe('$fromStep keeps bound strings literal, golden', () => {
  it('records text that looks like $alias / =expr / {placeholder} and replays it unchanged, at top level and in a loop', () => {
    const labels = defineCommand({
      name: 'zz_golden_labels',
      description: 'test only: read-only query answering strings that look like plan instructions',
      annotations: { readOnly: true },
      params: z.object({}),
      run: (doc) => ({
        document: doc,
        summary: 'labels',
        affected: [],
        data: { labels: ['=1+1', '$first', '$x{i}'], shapes: [{ $fromStep: 'q', path: '' }, { $literal: 'kept' }] },
      }),
    });
    const store = defineCommand({
      name: 'zz_golden_store',
      description: 'test only: mutating command that keeps its object param as the name of a new layer',
      params: z.object({ value: z.record(z.string(), z.unknown()).describe('any object') }),
      run: (doc, { value }) => {
        const id = `zz-${JSON.stringify(value)}`;
        const layer = { id, name: JSON.stringify(value), visible: true, locked: false };
        const layerOrder = doc.layerOrder.includes(id) ? doc.layerOrder : [...doc.layerOrder, id];
        return { document: { ...doc, layers: { ...doc.layers, [id]: layer }, layerOrder }, summary: 'stored', affected: [id] };
      },
    });
    registerCommands('test:golden-labels', [labels as never, store as never]);
    const shape = (index: number): Record<string, unknown> => ({
      command: 'zz_golden_store',
      params: { value: { $fromStep: 'q', path: `shapes.${index}` } },
    });
    const text = (index: number, y: number): Record<string, unknown> => ({
      command: 'add_text',
      params: { content: { $fromStep: 'q', path: `labels.${index}` }, position: [0, y, 0], height: 1 },
    });
    const actions = [
      { command: 'zz_golden_labels', params: {}, as: 'q' },
      { command: 'add_box', params: { size: [1, 1, 1] }, as: 'first' },
      text(0, 0),
      text(1, 1),
      text(2, 2),
      shape(0),
      shape(1),
      { repeat: { count: 2 }, actions: [text(0, 3), text(1, 4), text(2, 5), shape(0), shape(1)] },
    ];
    const result = execute(createEmptyDocument(), 'build_project', { actions });
    expect((result.data as { failedAt: number | null }).failedAt).toBeNull();
    const contents = (doc: typeof result.document): unknown[] => doc.order.map((id) => (doc.entities[id] as { content?: unknown }).content);
    expect(contents(result.document).filter((c) => c !== undefined)).toEqual([
      '=1+1',
      '$first',
      '$x{i}',
      ...Array(2).fill(['=1+1', '$first', '$x{i}']).flat(),
    ]);
    const layerNames = (doc: typeof result.document): string[] => Object.values(doc.layers).map((layer) => layer.name);
    expect(layerNames(result.document)).toContain('{"$fromStep":"q","path":""}');
    expect(layerNames(result.document)).toContain('{"$literal":"kept"}');
    expect(normalize(result.document)).toMatchSnapshot('document');
    const replayed = execute(result.document, 'replay_history', {});
    expect(contents(replayed.document)).toEqual(contents(result.document));
    expect(layerNames(replayed.document)).toEqual(layerNames(result.document));
    expect(normalizeGeometry(replayed.document)).toEqual(normalizeGeometry(result.document));
  });
});
