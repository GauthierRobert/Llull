/**
 * LIM-1: `upgrade_document` moves a document made before the joined sweep face layout onto it: marker set, fitted sweeps re-fitted by replay, the persistent
 * names stored in steps renumbered (an old f<k> is the joined face holding ring edge k), unmappable names refused with the document unchanged.
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type FeatureStep, type SweepEntity } from '@core/model/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { fitSweepFaces, fitToleranceOf } from '@core/geometry/sweepEval/fitted';
import { commonMapping, renameFaceNames, sweepFaceMapping } from '@core/geometry/naming/sweepLayoutNames';
import { renameRecipes, renameSteps } from '@core/commands/document/upgradeNames';
import { defaultContext } from '@core/commands/context';
import { defineCommand, z } from '@core/commands/schema';
import { commandError, noop } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { expectPure } from '../../helpers/expectNoOp';

const PARAMS = {
  path: [
    [0, 0, 0],
    [0, 40, 120],
    [30, 90, 220],
    [80, 110, 300],
  ],
  smooth: true,
  stations: [
    { at: 0, radius: 60 },
    { at: 0.5, radiusX: 50, radiusY: 40 },
    { at: 1, radius: 30 },
  ],
};
/** 4 runs of 24 ring edges: 96 faces per-edge, 8 joined (12 edges each). */
const OLD_FACES = 96;
const NEW_FACES = 8;

const legacy = (doc: CadDocument): CadDocument =>
  JSON.parse(
    JSON.stringify(doc, (key, value: unknown) => (key === 'faceLayout' || key === 'sweepFaceLayout' ? undefined : value)),
  ) as CadDocument;
const sweepsOf = (doc: CadDocument): SweepEntity[] => Object.values(doc.entities).filter((e): e is SweepEntity => e.kind === 'sweep');
const facesOf = (doc: CadDocument): number[] =>
  sweepsOf(doc).map((sweep) => {
    const fit = fitSweepFaces(sweep, fitToleranceOf(sweep));
    return 'faces' in fit ? fit.faces.length : -1;
  });
/** A recorded step of an old document that holds persistent names (a fillet / face pick records them in its params). */
const withNames = (doc: CadDocument, names: Record<string, unknown>): CadDocument => {
  const box = execute(doc, 'add_box', { size: [10, 10, 10], position: [500, 0, 0] });
  const [last] = box.document.featureHistory.slice(-1);
  return {
    ...box.document,
    featureHistory: [
      ...box.document.featureHistory.slice(0, -1),
      { ...(last as FeatureStep), params: { ...(last?.params as object), ...names } },
    ],
  };
};
const paramsOf = (doc: CadDocument, index: number): Record<string, unknown> => doc.featureHistory[index]?.params as Record<string, unknown>;

describe('sweep layout name mapping', () => {
  const sweep = sweepsOf(execute(legacy(createEmptyDocument()), 'sweep_profile', PARAMS).document)[0] as SweepEntity;

  it('reads the grouping from the two fits: 96 ring-edge faces -> 8, caps shift down', () => {
    const mapping = sweepFaceMapping(sweep);
    expect(mapping).toMatchObject({ lateralFaces: OLD_FACES, joinedFaces: NEW_FACES });
    expect(mapping?.groupOf.slice(0, 13)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(renameFaceNames('f11', mapping as never).text).toBe('f0');
    expect(renameFaceNames('f12', mapping as never).text).toBe('f1');
    expect(renameFaceNames('f96', mapping as never).text).toBe('f8');
    expect(renameFaceNames('blend(e(f11|f12))~inner', mapping as never)).toEqual({ text: 'blend(e(f0|f1))~inner', vanished: [] });
    expect(renameFaceNames('e(f0|f1)', mapping as never).vanished).toEqual(['e(f0|f1)']);
    expect(renameFaceNames('e(f11|b:z+)#2', mapping as never).text).toBe('e(f0|b:z+)#2');
    expect(renameFaceNames('swp-1:f11 af11 f11x', mapping as never).text).toBe('swp-1:f11 af11 f11x');
  });

  it('has no mapping for a sweep without fitted faces, and agrees across identical sweeps only', () => {
    const plain = execute(legacy(createEmptyDocument()), 'sweep_profile', { path: PARAMS.path, radius: 5 }).document;
    expect(sweepFaceMapping(sweepsOf(plain)[0] as SweepEntity)).toBeNull();
    const mapping = sweepFaceMapping(sweep);
    expect(commonMapping([])).toBeNull();
    expect(commonMapping([mapping as never, mapping as never])).toBe(mapping);
    expect(commonMapping([mapping as never, { lateralFaces: 4, joinedFaces: 2, groupOf: [0, 0, 1, 1] }])).toBe('ambiguous');
    expect(commonMapping([{ lateralFaces: 2, joinedFaces: 2, groupOf: [0, 1] }])).toBeNull();
  });

  it('renames only name-bearing keys of steps and recipes', () => {
    const mapping = sweepFaceMapping(sweep) as never;
    const step: FeatureStep = {
      id: 'step-1',
      name: 'x',
      params: { id: 'f11', label: 'f11', edgeNames: ['e(f11|f12)'], corners: [{ name: 'f12' }], other: { faceName: 'f13' } },
    };
    const report = renameSteps([step], mapping);
    expect(report.steps[0]?.params).toEqual({
      id: 'f11',
      label: 'f11',
      edgeNames: ['e(f0|f1)'],
      corners: [{ name: 'f1' }],
      other: { faceName: 'f1' },
    });
    expect(report.renamed).toBe(3);
    expect(renameSteps([step], 'ambiguous').ambiguous).toHaveLength(3);
    const recipes = renameRecipes({ r: { name: 'r', steps: [step] } }, mapping);
    expect(recipes.recipes['r']?.steps[0]?.params).toMatchObject({ edgeNames: ['e(f0|f1)'] });
    const quiet: FeatureStep = { id: 'q', name: 'z', params: { faceName: 'swp-1:top', names: ['two words f1'] } };
    expect(renameSteps([quiet], 'ambiguous').ambiguous).toEqual([]);
    expect(renameSteps([quiet], mapping).steps[0]).toEqual(quiet);
    const seam: FeatureStep = { id: 's', name: 'y', params: { edgeNames: ['e(f0|f1)'] } };
    expect(renameRecipes({ r: { name: 'r', steps: [seam] } }, mapping).report.vanished).toEqual([
      'recipe r, s (y): e(f0|f1) (in e(f0|f1))',
    ]);
    expect(renameRecipes({ r: { name: 'r', steps: [step] } }, 'ambiguous').report.ambiguous).toHaveLength(3);
    expect(renameSteps([{ id: 's', name: 'y', params: { edgeNames: ['e(f0|f1)'] } }], mapping).vanished).toHaveLength(1);
  });
});

describe('upgrade_document', () => {
  beforeAll(async () => setGeometryKernel(await createManifoldKernel()), 60_000);
  afterAll(() => setGeometryKernel(null));

  const oldDoc = (names: Record<string, unknown>): CadDocument =>
    withNames(legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document), names);

  it('re-fits the sweep, renumbers stored names, sets the marker, records one step', () => {
    const old = oldDoc({ edgeNames: ['e(f11|f12)', 'e(f95|f96)'], faceNames: ['f13', 'f96'] });
    expect(facesOf(old)).toEqual([OLD_FACES]);
    const result = execute(old, 'upgrade_document', {});
    expect(result.summary).toContain('upgrade_document: 1 fitted sweep(s) re-fitted');
    const upgraded = result.document;
    expect(upgraded.sweepFaceLayout).toBe('joined');
    expect(facesOf(upgraded)).toEqual([NEW_FACES]);
    expect(sweepsOf(upgraded)[0]?.faceLayout).toBe('joined');
    expect(paramsOf(upgraded, 1)).toMatchObject({ edgeNames: ['e(f0|f1)', 'e(f7|f8)'], faceNames: ['f1', 'f8'] });
    expect(upgraded.featureHistory.map((s) => s.name)).toEqual(['sweep_profile', 'add_box', 'upgrade_document']);
    expect(result.affected).toContain(sweepsOf(upgraded)[0]?.id);
    expect(Object.keys(upgraded.entities).sort()).toEqual(Object.keys(old.entities).sort());
  });

  it('keeps the geometry intent: the sweep entity is the same but for its layout', () => {
    const old = oldDoc({});
    const upgraded = execute(old, 'upgrade_document', {}).document;
    const { faceLayout, ...rest } = sweepsOf(upgraded)[0] as SweepEntity;
    expect(faceLayout).toBe('joined');
    expect(rest).toEqual(sweepsOf(old)[0]);
  });

  it('is idempotent: a joined document is a named no-op', () => {
    const once = execute(oldDoc({}), 'upgrade_document', {}).document;
    const again = execute(once, 'upgrade_document', { to: 'joined-sweep-faces' });
    expect(again.document).toBe(once);
    expect(again.affected).toEqual([]);
    expect(again.summary).toContain('already on the joined');
    expect(execute(createEmptyDocument(), 'upgrade_document', {}).summary).toContain('already on the joined');
  });

  it('is pure and a replay of the upgraded history reproduces it (the upgrade step replays as a no-op)', () => {
    const old = oldDoc({ edgeNames: ['e(f11|f12)'] });
    expectPure(old, () => execute(old, 'upgrade_document', {}));
    const upgraded = execute(old, 'upgrade_document', {}).document;
    const replayed = execute(upgraded, 'replay_history', {});
    expect(replayed.error).toBeUndefined();
    expect(facesOf(replayed.document)).toEqual([NEW_FACES]);
    expect(replayed.document.featureHistory).toEqual(upgraded.featureHistory);
    expect(paramsOf(replayed.document, 1)).toMatchObject({ edgeNames: ['e(f0|f1)'] });
  });

  it('survives save and load, and a sweep added afterwards joins', () => {
    const upgraded = execute(oldDoc({}), 'upgrade_document', {}).document;
    const loaded = deserializeDocument(serializeDocument(upgraded));
    expect(loaded.sweepFaceLayout).toBe('joined');
    const added = execute(loaded, 'sweep_profile', { ...PARAMS, id: 'second' }).document;
    expect(facesOf(added)).toEqual([NEW_FACES, NEW_FACES]);
  });

  it('refuses, document unchanged, when a stored edge lies inside one joined face', () => {
    const old = oldDoc({ edgeNames: ['e(f3|f4)', 'e(f11|f12)'] });
    const result = execute(old, 'upgrade_document', {});
    expect(result.document).toBe(old);
    expect(result.affected).toEqual([]);
    expect(result.error?.code).toBe('UPG_NAMES_VANISH');
    expect(result.summary).toContain('1 stored edge name(s)');
    expect(result.summary).toContain('step-2 (add_box): e(f3|f4)');
  });

  it('refuses names it cannot attribute when two fitted sweeps number differently', () => {
    const first = legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document);
    const second = execute(first, 'sweep_profile', {
      path: PARAMS.path,
      smooth: true,
      stations: [
        { at: 0, radius: 20 },
        { at: 1, radius: 30 },
      ],
      id: 'second',
    }).document;
    const result = execute(withNames(second, { faceNames: ['f13'] }), 'upgrade_document', {});
    expect(result.error?.code).toBe('UPG_AMBIGUOUS_NAMES');
    expect(result.summary).toContain('f13');
    const none = execute(second, 'upgrade_document', {});
    expect(none.error).toBeUndefined();
    expect(facesOf(none.document)).toEqual([NEW_FACES, expect.any(Number)]);
  });

  it('re-fits a sweep whose faces nothing joins (round section) without renumbering', () => {
    const round = legacy(
      execute(createEmptyDocument(), 'sweep_profile', { path: PARAMS.path, smooth: true, radius: 5, twistTurns: 0.25 }).document,
    );
    expect(facesOf(round)[0]).toBeGreaterThan(0);
    const result = execute(round, 'upgrade_document', {});
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(result.summary).toContain('no face renumbered');
    expect(facesOf(result.document)).toEqual(facesOf(round));
  });

  it('only sets the marker when the document has no fitted sweep', () => {
    const plain = legacy(execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document);
    const result = execute(plain, 'upgrade_document', {});
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(result.summary).toContain('no fitted sweep');
    expect(result.document.featureHistory.map((s) => s.name)).toEqual(['add_box', 'upgrade_document']);
  });

  it('refuses an entity the history does not regenerate', () => {
    const old = oldDoc({});
    const orphan = { ...old, featureHistory: old.featureHistory.filter((s) => s.name !== 'add_box') };
    const result = execute(orphan, 'upgrade_document', {});
    expect(result.error?.code).toBe('UPG_NOT_REGENERABLE');
    expect(result.document).toBe(orphan);
  });

  const probeContext = (name: string, failWhen: (doc: CadDocument) => boolean): ExecutionContext => {
    const probe = defineCommand({
      name,
      description: 'test probe',
      params: z.object({}),
      run: (doc): CommandResult =>
        failWhen(doc) ? { ...noop(doc, 'probe failed'), error: commandError('PROBE', 'x') } : { ...noop(doc, 'ok') },
    });
    const context = defaultContext();
    return { ...context, registry: (requested) => (requested === name ? (probe as never) : context.registry(requested)) };
  };
  const withProbe = (name: string): CadDocument => {
    const old = oldDoc({});
    return { ...old, featureHistory: [...old.featureHistory, { id: 'step-9', name, params: {}, suppressed: false }] };
  };

  it('refuses a step that fails after renaming, listing it', () => {
    const doc = withProbe('probe_after');
    const result = execute(
      doc,
      'upgrade_document',
      {},
      probeContext('probe_after', (d) => d.sweepFaceLayout === 'joined'),
    );
    expect(result.error).toMatchObject({ code: 'UPG_REPLAY_FAILED', ids: ['step-9'] });
    expect(result.summary).toContain('step-9 (probe_after)');
    expect(result.document).toBe(doc);
  });

  it('does not blame the upgrade for a step that already failed', () => {
    const result = execute(
      withProbe('probe_before'),
      'upgrade_document',
      {},
      probeContext('probe_before', () => true),
    );
    expect(result.error).toBeUndefined();
    expect(result.document.sweepFaceLayout).toBe('joined');
  });

  it('refuses a fitted sweep that cannot be fitted', () => {
    const old = oldDoc({});
    const sweep = sweepsOf(old)[0] as SweepEntity;
    const broken = {
      ...old,
      entities: {
        ...old.entities,
        [sweep.id]: {
          ...sweep,
          section: { shape: 'circle', radius: 60, innerRadius: 1 },
          stations: sweep.stations,
          orientation: { mode: 'frenet' },
        },
      },
    };
    expect(execute(broken as CadDocument, 'upgrade_document', {}).error?.code).toBe('UPG_FIT_FAILED');
  });
});

describe('upgrade_document without a kernel', () => {
  it('refuses when a live step needs the kernel, naming it', () => {
    const old = legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document);
    const withBoolean = {
      ...old,
      featureHistory: [...old.featureHistory, { id: 'step-5', name: 'fillet_edge', params: {}, suppressed: false }],
    };
    const result = execute(withBoolean, 'upgrade_document', {}, { ...defaultContext(), kernel: null });
    expect(result.error?.code).toBe('UPG_KERNEL_REQUIRED');
    expect(result.document).toBe(withBoolean);
    expect(result.summary).toContain("'fillet_edge'");
  });

  it('upgrades a sweep-only history (no kernel step) and says names were not verified', () => {
    const result = execute(
      legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document),
      'upgrade_document',
      {},
      { ...defaultContext(), kernel: null },
    );
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(result.summary).toContain('No kernel');
  });
});
