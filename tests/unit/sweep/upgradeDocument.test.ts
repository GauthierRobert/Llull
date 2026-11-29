/**
 * LIM-1: `upgrade_document` moves a document made before the joined sweep face layout onto it: marker set, fitted sweeps re-fitted by replay, the persistent
 * names stored in steps that were picked on a sweep renumbered (an old f<k> is the joined face holding ring edge k) after a geometric check, anything that
 * cannot be mapped refused with the document unchanged. No step is recorded (history meta-command).
 */
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { createManifoldKernel } from '@kernel-manifold/manifoldKernel';
import { setGeometryKernel, type GeometryKernel, type ShapeHandle, type ShapeTopology } from '@core/geometry/kernel';
import { execute } from '@core/commands/registry';
import { defaultContext } from '@core/commands/context';
import { defineCommand, z } from '@core/commands/schema';
import { commandError, noop } from '@core/commands/noop';
import type { CommandResult, ExecutionContext } from '@core/commands/types';
import { createEmptyDocument, type CadDocument, type FeatureStep, type ShapeRecipe, type SweepEntity } from '@core/model/types';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { fitSweepFaces, fitToleranceOf } from '@core/geometry/sweepEval/fitted';
import {
  layoutMismatches,
  orderUnpinned,
  renameFaceNames,
  sweepFaceMapping,
  type FaceMapping,
} from '@core/geometry/naming/sweepLayoutNames';
import { renameSteps, recipeNameHolders } from '@core/commands/document/upgradeNames';
import { nameSpecOf } from '@core/commands/document/upgradeNameTable';
import { expectPure } from '../../helpers/expectNoOp';
import { loadSample, run } from '../plm/scenarioRunner';
import { APPROVALS, T, inWork } from '../plm/fixtures';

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

/** Exact-kernel stand-in: names the faces of a fitted sweep f<k> by layout (area = ring edges held, caps last), edges e(f<j>|f<j+1>) at the seam position. */
function namedKernel(options: { capArea?: number; capEdge?: boolean; uncapped?: boolean; noSeams?: boolean } = {}): GeometryKernel {
  const topologyOf = (recipe: ShapeRecipe): ShapeTopology | null => {
    if (recipe.op !== 'solid' || recipe.entity.kind !== 'sweep') return null;
    const fit = fitSweepFaces(recipe.entity, fitToleranceOf(recipe.entity));
    if ('code' in fit) return null;
    const held = fit.surfaces.map((surface) => surface.knotsU.length - 1);
    const lateral = held.length;
    const faces: ShapeTopology['faces'][number][] = held.map((area, k) => ({ index: k, name: `f${k}`, surface: 'bspline', area }));
    const capArea = options.capArea ?? 100;
    if (options.uncapped !== true) {
      faces.push({ index: lateral, name: `f${lateral}`, surface: 'plane', area: capArea, normal: [0, 0, -1] });
      faces.push({ index: lateral + 1, name: `f${lateral + 1}`, surface: 'plane', area: capArea, normal: [0, 0, 1] });
    }
    let boundary = 0;
    const edges = held.slice(0, -1).map((span, k): ShapeTopology['edges'][number] => {
      boundary += span;
      const at: [number, number, number] = [boundary, 0, 0];
      return {
        index: k,
        name: `e(f${k}|f${k + 1})`,
        curve: 'bspline',
        length: 1,
        start: at,
        end: at,
        mid: at,
        seam: false,
        degenerate: false,
      };
    });
    if (options.noSeams === true && recipe.entity.faceLayout !== 'joined')
      return { solids: 1, faces, edges: edges.slice(0, 1).map((edge) => ({ ...edge, name: 'e(inner)' })), vertices: 0, volume: 1 };
    if (options.capEdge === true) {
      const at: [number, number, number] = [0, 1, 0];
      edges.push({
        index: edges.length,
        name: `e(f0|f${lateral})`,
        curve: 'bspline',
        length: 1,
        start: at,
        end: at,
        mid: at,
        seam: false,
        degenerate: false,
      });
    }
    return { solids: 1, faces, edges, vertices: 0, volume: 1 };
  };
  const stub = {
    name: 'named-stub',
    supports: () => true,
    evaluate: (recipe: ShapeRecipe) => ({ recipe }) as unknown as ShapeHandle,
    tessellate: () => null,
    topology: (handle: ShapeHandle) => topologyOf((handle as unknown as { recipe: ShapeRecipe }).recipe),
    exportStep: () => null,
  };
  return stub as unknown as GeometryKernel;
}
const withKernel = (kernel: GeometryKernel | null): ExecutionContext => ({ ...defaultContext(), kernel });

/** A step of an old document that holds names picked on `target` (set_cfd_boundary needs no kernel; fillet_edge does). */
const picked = (id: string, command: string, params: Record<string, unknown>): FeatureStep => ({
  id,
  name: command,
  params,
  suppressed: false,
});
const oldDocWith = (build: (sweepId: string) => FeatureStep[]): CadDocument => {
  const base = legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document);
  const sweepId = sweepsOf(base)[0]?.id as string;
  return { ...base, featureHistory: [...base.featureHistory, ...build(sweepId)] };
};
const cfd = (id: string, sweepId: string, refs: string[]): FeatureStep =>
  picked(id, 'set_cfd_boundary', { caseId: 'c', kind: 'wall', entityId: sweepId, faceRefs: refs });
const refsOf = (doc: CadDocument, index: number): unknown => (doc.featureHistory[index]?.params as { faceRefs?: unknown }).faceRefs;

describe('sweep layout name mapping', () => {
  const sweep = sweepsOf(execute(legacy(createEmptyDocument()), 'sweep_profile', PARAMS).document)[0] as SweepEntity;
  const mapping = sweepFaceMapping(sweep) as FaceMapping;

  it('reads the grouping from the two fits: 96 ring-edge faces -> 8, caps shift down', () => {
    expect(mapping).toMatchObject({ lateralFaces: OLD_FACES, joinedFaces: NEW_FACES });
    expect(mapping.groupOf.slice(0, 13)).toEqual([0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1]);
    expect(renameFaceNames('f11', mapping).text).toBe('f0');
    expect(renameFaceNames('f12', mapping).text).toBe('f1');
    expect(renameFaceNames('f96', mapping).text).toBe('f8');
    expect(renameFaceNames('blend(e(f11|f12))~inner', mapping)).toEqual({ text: 'blend(e(f0|f1))~inner', vanished: [] });
    expect(renameFaceNames('e(f0|f1)', mapping).vanished).toEqual(['e(f0|f1)']);
    expect(renameFaceNames('e(f11|b:z+)#2', mapping).text).toBe('e(f0|b:z+)#2');
    expect(renameFaceNames('swp-1:f11 af11 f11x', mapping).text).toBe('swp-1:f11 af11 f11x');
  });

  it('has no mapping for a sweep without fitted faces', () => {
    const plain = execute(legacy(createEmptyDocument()), 'sweep_profile', { path: PARAMS.path, radius: 5 }).document;
    expect(sweepFaceMapping(sweepsOf(plain)[0] as SweepEntity)).toBeNull();
  });

  it('reads names only at the paths of the command table, and only on a sweep', () => {
    const target = { kind: 'sweep', entity: sweep, mapping } as const;
    const fillet = picked('s1', 'fillet_edge', { id: sweep.id, edgeNames: ['e(f11|f12)'], corners: [{ name: 'f12' }], label: 'f11' });
    const report = renameSteps([fillet], () => target);
    expect(report.steps[0]?.params).toEqual({ id: sweep.id, edgeNames: ['e(f0|f1)'], corners: [{ name: 'f1' }], label: 'f11' });
    expect(report.renamed).toBe(2);
    const correlation = picked('s2', 'set_correlation', { names: ['f1', 'f2'] });
    expect(renameSteps([correlation], () => target).steps[0]).toBe(correlation);
    expect(nameSpecOf('set_correlation')).toBeUndefined();
    expect(nameSpecOf('toString')).toBeUndefined();
    const unrelated = picked('s3', 'fillet_edge', { id: 'box', edgeNames: ['e(f3|f5)'] });
    expect(renameSteps([unrelated], () => null).steps[0]).toBe(unrelated);
    const noNames = picked('s4', 'fillet_edge', { id: 'box', edgeNames: ['e(b:x+|b:z+)'] });
    expect(renameSteps([noNames], () => target).steps[0]).toBe(noNames);
    const derived = renameSteps([unrelated], () => ({ kind: 'derived' }));
    expect(derived.derived).toEqual(['s3 (fillet_edge): e(f3|f5)']);
    expect(derived.steps[0]).toBe(unrelated);
    const seam = renameSteps([picked('s5', 'fillet_edge', { id: sweep.id, edgeNames: ['e(f0|f1)'] })], () => target);
    expect(seam.vanished).toEqual(['s5 (fillet_edge): e(f0|f1) (in e(f0|f1))']);
  });

  it('lists recipe steps that hold face names', () => {
    const step = picked('r1', 'fillet_edge', { id: 'x', edgeNames: ['e(f3|f4)'] });
    expect(recipeNameHolders({ r: { name: 'r', steps: [step] } })).toEqual(['recipe r, r1 (fillet_edge): e(f3|f4)']);
    expect(recipeNameHolders({ r: { name: 'r', steps: [picked('r2', 'add_box', { size: [1, 1, 1] })] } })).toEqual([]);
    const plan = picked('r3', 'build_project', { actions: [{ command: 'fillet_edge', params: { id: 'x', edgeNames: ['f2'] } }] });
    expect(recipeNameHolders({ r: { name: 'r', steps: [plan] } })).toEqual(['recipe r, r3 (build_project): fillet_edge f2']);
  });
});

describe('layoutMismatches (the geometric check)', () => {
  const sweep = sweepsOf(execute(legacy(createEmptyDocument()), 'sweep_profile', PARAMS).document)[0] as SweepEntity;
  const mapping = sweepFaceMapping(sweep) as FaceMapping;
  const kernel = (options?: { capArea?: number }): GeometryKernel => namedKernel(options);
  const topology = (entity: SweepEntity, k: GeometryKernel): ShapeTopology => {
    const shape = k.evaluate({ op: 'solid', entity }) as ShapeHandle;
    return k.topology(shape) as ShapeTopology;
  };
  const before = topology(sweep, kernel());
  const after = topology({ ...sweep, faceLayout: 'joined' }, kernel());

  it('holds when areas, cap normals and seam midpoints correspond', () => {
    expect(layoutMismatches(before, after, mapping)).toEqual([]);
  });

  it('reports a joined face of the wrong area, a changed cap, and a moved seam', () => {
    const wrongFace = { ...after, faces: after.faces.map((face) => (face.name === 'f3' ? { ...face, area: face.area + 1 } : face)) };
    expect(layoutMismatches(before, wrongFace, mapping)?.[0]).toContain('f3: area');
    const noFace = { ...after, faces: after.faces.filter((face) => face.name !== 'f2') };
    expect(layoutMismatches(before, noFace, mapping)?.[0]).toContain('f2: area missing');
    expect(layoutMismatches(before, topology({ ...sweep, faceLayout: 'joined' }, kernel({ capArea: 7 })), mapping)?.join()).toContain(
      'cap not found',
    );
    const flipped = {
      ...after,
      faces: after.faces.map((face) => (face.normal ? { ...face, normal: [0, 0, -face.normal[2]] as const } : face)),
    };
    expect(layoutMismatches(before, flipped, mapping)?.join()).toContain('cap not found');
    const moved = { ...after, edges: after.edges.map((edge) => ({ ...edge, mid: [edge.mid[0] + 5, 0, 0] as const })) };
    expect(layoutMismatches(before, moved, mapping)?.join()).toContain('no edge e(f0|f1)');
    const reversed = {
      ...after,
      edges: after.edges.map((edge) => ({ ...edge, name: edge.name?.replace(/^e\(f(\d+)\|f(\d+)\)$/, 'e(f$2|f$1)') })),
    };
    expect(layoutMismatches(before, reversed as unknown as ShapeTopology, mapping)).toEqual([]);
  });

  it('catches a swap of two joined faces when a cap edge pins which is which', () => {
    const capped = (entity: SweepEntity): ShapeTopology => topology(entity, namedKernel({ capEdge: true }));
    const [oldTop, newTop] = [capped(sweep), capped({ ...sweep, faceLayout: 'joined' })];
    expect(layoutMismatches(oldTop, newTop, mapping)).toEqual([]);
    const swap = (name: string | undefined): string | undefined =>
      name?.replace(/f([01])(?!\d)/g, (_m, digit: string) => `f${1 - Number(digit)}`);
    const swapped = { ...newTop, edges: newTop.edges.map((edge) => ({ ...edge, name: swap(edge.name) })) } as unknown as ShapeTopology;
    expect(layoutMismatches(oldTop, swapped, mapping)?.join()).toContain('no edge e(f0|f8)');
  });

  it('cannot pin the order of interchangeable joined faces without a cap, but can with a cap, unequal areas or linked runs', () => {
    const edge = (name: string, x: number): ShapeTopology['edges'][number] => ({
      index: 0,
      name,
      curve: 'bspline',
      length: 1,
      start: [x, 0, 0],
      end: [x, 0, 0],
      mid: [x, 0, 0],
      seam: false,
      degenerate: false,
    });
    const face = (name: string, area: number): ShapeTopology['faces'][number] => ({ index: 0, name, surface: 'bspline', area });
    const ring: FaceMapping = { lateralFaces: 4, joinedFaces: 2, groupOf: [0, 0, 1, 1] };
    const old = (extra: ShapeTopology['faces'][number][] = []): ShapeTopology => ({
      solids: 1,
      faces: [face('f0', 1), face('f1', 1), face('f2', 1), face('f3', 1), ...extra],
      edges: [edge('e(f1|f2)', 2), edge('e(f3|f0)', 0), edge('e(f0|f1)', 1)],
      vertices: 0,
      volume: 1,
    });
    const joined = (...edges: ShapeTopology['edges'][number][]): ShapeTopology => ({
      solids: 1,
      faces: [face('f0', 2), face('f1', 2)],
      edges,
      vertices: 0,
      volume: 1,
    });
    const twice = joined(edge('e(f0|f1)#1', 2), edge('e(f1|f0)#2', 0));
    expect(layoutMismatches(old(), twice, ring)).toEqual([]);
    expect(orderUnpinned(old(), ring)).toBe(true);
    expect(orderUnpinned(old([face('f4', 5)]), ring)).toBe(false);
    const uneven = { ...old(), faces: [face('f0', 3), face('f1', 1), face('f2', 1), face('f3', 1)] };
    expect(orderUnpinned(uneven, ring)).toBe(false);
    const open: ShapeTopology = { ...old(), edges: [edge('e(f1|f2)', 2), edge('e(f0|f1)', 1)] };
    expect(orderUnpinned(open, ring)).toBe(true);
    const two: FaceMapping = { lateralFaces: 8, joinedFaces: 4, groupOf: [0, 0, 1, 1, 2, 2, 3, 3] };
    const eight = (edges: ShapeTopology['edges'][number][]): ShapeTopology => ({
      ...old(),
      faces: Array.from({ length: 8 }, (_, k) => face(`f${k}`, 1)),
      edges,
    });
    const crossRun = [edge('e(f1|f2)', 1), edge('e(f3|f4)', 2), edge('e(f5|f6)', 3), edge('e(f7|f0)', 4)];
    expect(orderUnpinned(eight(crossRun), two)).toBe(false);
    expect(orderUnpinned(eight([edge('e(f1|f2)', 1), edge('e(f5|f6)', 3)]), two)).toBe(true);
    expect(orderUnpinned(eight([edge('e(f1|f2)#2', 1), edge('e(f3|f4)#1', 2), edge('e(f5|f6)', 3), edge('e(f7|f0)', 4)]), two)).toBe(false);
  });

  it('cannot check a topology without persistent names', () => {
    const unnamed = { ...after, faces: after.faces.map((face) => ({ ...face, name: undefined })) };
    expect(layoutMismatches(before, unnamed as unknown as ShapeTopology, mapping)).toBeNull();
    expect(layoutMismatches({ ...before, edges: [] }, after, mapping)).toBeNull();
  });
});

describe('upgrade_document', () => {
  const run1 = (doc: CadDocument, ctx: ExecutionContext = withKernel(namedKernel())): CommandResult =>
    execute(doc, 'upgrade_document', {}, ctx);

  it('renumbers names picked on the sweep, re-fits it, sets the marker and records no step', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['f13', 'e(f11|f12)', 'blend(e(f95|f96))~inner'])]);
    expect(facesOf(old)).toEqual([OLD_FACES]);
    const result = run1(old);
    expect(result.summary).toContain('upgrade_document: 1 fitted sweep(s) re-fitted');
    const upgraded = result.document;
    expect(upgraded.sweepFaceLayout).toBe('joined');
    expect(facesOf(upgraded)).toEqual([NEW_FACES]);
    expect(sweepsOf(upgraded)[0]?.faceLayout).toBe('joined');
    expect(refsOf(upgraded, 1)).toEqual(['f1', 'e(f0|f1)', 'blend(e(f7|f8))~inner']);
    expect(upgraded.featureHistory.map((s) => s.name)).toEqual(['sweep_profile', 'set_cfd_boundary']);
    expect(upgraded.nextStepNumber).toBe(old.nextStepNumber);
    expect(result.affected).toEqual([sweepsOf(upgraded)[0]?.id]);
  });

  it('keeps the geometry intent: the sweep entity is the same but for its layout', () => {
    const old = oldDocWith(() => []);
    const upgraded = run1(old, withKernel(null)).document;
    const { faceLayout, ...rest } = sweepsOf(upgraded)[0] as SweepEntity;
    expect(faceLayout).toBe('joined');
    expect(rest).toEqual(sweepsOf(old)[0]);
  });

  it('leaves names picked on a body that is not a sweep, and unrelated names, untouched', () => {
    const old = oldDocWith((id) => [
      picked('step-8', 'add_box', { size: [1, 1, 1], id: 'box' }),
      picked('step-9', 'fillet_edge', { id: 'box', edgeNames: ['e(f3|f5)'], radius: 1 }),
      picked('step-10', 'set_correlation', { names: ['f1', 'f2'] }),
      cfd('step-11', id, ['f13']),
    ]);
    const result = run1(old);
    expect(result.error).toBeUndefined();
    const history = result.document.featureHistory;
    expect(history[2]?.params).toEqual(old.featureHistory[2]?.params);
    expect(history[3]?.params).toEqual(old.featureHistory[3]?.params);
    expect(refsOf(result.document, 4)).toEqual(['f1']);
  });

  it('is idempotent: a joined document is a named no-op', () => {
    const once = run1(oldDocWith(() => [])).document;
    const again = run1(once);
    expect(again.document).toBe(once);
    expect(again.affected).toEqual([]);
    expect(again.summary).toContain('already on the joined');
    expect(run1(createEmptyDocument()).summary).toContain('already on the joined');
  });

  it('is pure, and a replay of the upgraded history reproduces it', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['e(f11|f12)'])]);
    expectPure(old, () => run1(old));
    const upgraded = run1(old).document;
    const replayed = execute(upgraded, 'replay_history', {}, withKernel(namedKernel()));
    expect(facesOf(replayed.document)).toEqual([NEW_FACES]);
    expect(replayed.document.featureHistory).toEqual(upgraded.featureHistory);
    expect(replayed.document.sweepFaceLayout).toBe('joined');
  });

  it('history meta-commands behave afterwards: suppressing and restoring the sweep keeps the joined layout', () => {
    const upgraded = run1(oldDocWith(() => [])).document;
    const stepId = upgraded.featureHistory[0]?.id as string;
    const hidden = execute(upgraded, 'set_step_suppressed', { stepId, suppressed: true }).document;
    expect(sweepsOf(hidden)).toHaveLength(0);
    const shown = execute(hidden, 'set_step_suppressed', { stepId, suppressed: false }).document;
    expect(facesOf(shown)).toEqual([NEW_FACES]);
  });

  it('survives save and load, and a sweep added afterwards joins', () => {
    const loaded = deserializeDocument(serializeDocument(run1(oldDocWith(() => [])).document));
    expect(loaded.sweepFaceLayout).toBe('joined');
    const added = execute(loaded, 'sweep_profile', { ...PARAMS, id: 'second' }).document;
    expect(facesOf(added)).toEqual([NEW_FACES, NEW_FACES]);
  });

  it('refuses, document unchanged, when a stored edge lies inside one joined face', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['e(f3|f4)', 'e(f11|f12)'])]);
    const result = run1(old);
    expect(result.document).toBe(old);
    expect(result.affected).toEqual([]);
    expect(result.error?.code).toBe('UPG_NAMES_VANISH');
    expect(result.summary).toContain('step-9 (set_cfd_boundary): e(f3|f4)');
  });

  it('refuses names picked on a body derived from a sweep (a blend of several operands)', () => {
    const withBox = execute(
      oldDocWith(() => []),
      'add_box',
      { size: [1, 1, 1] },
    ).document;
    const [sweepId, boxId] = withBox.order as [string, string];
    const old = {
      ...withBox,
      featureHistory: [
        ...withBox.featureHistory,
        picked('step-9', 'blend_union', { ids: [sweepId, boxId], radius: 1, joints: [{ name: 'e(f11|b:x+)', radius: 1 }] }),
      ],
    };
    const result = run1(old);
    expect(result.error?.code).toBe('UPG_DERIVED_NAMES');
    expect(result.document).toBe(old);
    expect(result.summary).toContain('step-9 (blend_union): e(f11|b:x+)');
  });

  /** A context whose `derive_probe` command adds a mesh whose recipe holds the sweep (what a boolean or fillet result carries). */
  const deriveContext = (command: string, shape: (sweep: SweepEntity) => unknown): ExecutionContext => {
    const probe = defineCommand({
      name: command,
      description: 'test probe',
      params: z.object({}),
      run: (doc): CommandResult => {
        const sweep = sweepsOf(doc)[0] as SweepEntity;
        const mesh = { ...sweep, id: 'derived', kind: 'mesh', mesh: { vertices: [], indices: [] }, brep: shape(sweep) };
        return {
          document: { ...doc, entities: { ...doc.entities, derived: mesh as never }, order: [...doc.order, 'derived'] },
          summary: 'derived',
          affected: ['derived'],
        };
      },
    });
    const context = withKernel(namedKernel());
    return { ...context, registry: (requested) => (requested === command ? (probe as never) : context.registry(requested)) };
  };
  it.each([
    [
      'derive_a',
      'a boolean of the sweep',
      (sweep: SweepEntity) => ({ op: 'boolean', a: { op: 'solid', entity: sweep }, b: { op: 'brep' } }),
    ],
    ['derive_b', 'a many-tool boolean', (sweep: SweepEntity) => ({ op: 'boolean', many: [{ op: 'solid', entity: sweep }], faces: [1, 2] })],
  ])('refuses names picked on %s, alone or with another operand', (command, _name, shape) => {
    const old = oldDocWith(() => [
      picked('step-8', command, {}),
      picked('step-9', 'fillet_edge', { id: 'derived', edgeNames: ['e(f3|f5)'], radius: 1 }),
      picked('step-10', 'blend_union', { ids: ['derived', 'derived'], radius: 1, joints: [{ name: 'f2', radius: 1 }] }),
    ]);
    const result = run1(old, deriveContext(command, shape));
    expect(result.error?.code).toBe('UPG_DERIVED_NAMES');
    expect(result.summary).toContain('step-9 (fillet_edge): e(f3|f5)');
    expect(result.summary).toContain('step-10 (blend_union): f2');
  });

  it('leaves names picked on a mesh that holds no sweep', () => {
    const old = oldDocWith(() => [
      picked('step-8', 'derive_c', {}),
      picked('step-9', 'fillet_edge', { id: 'derived', edgeNames: ['e(f3|f5)'], radius: 1 }),
    ]);
    const result = run1(
      old,
      deriveContext('derive_c', () => ({ op: 'boolean', a: { op: 'brep' }, b: { op: 'solid', entity: { kind: 'box' } } })),
    );
    expect(result.error).toBeUndefined();
    expect((result.document.featureHistory[2]?.params as { edgeNames: string[] }).edgeNames).toEqual(['e(f3|f5)']);
  });

  /** A context whose probe commands consume the sweep into a derived mesh (what a fillet on it leaves behind). */
  const consumeContext = (command: string): ExecutionContext => {
    const probe = defineCommand({
      name: command,
      description: 'test probe',
      params: z.object({}),
      run: (doc): CommandResult => {
        const sweep = sweepsOf(doc)[0] as SweepEntity;
        const { [sweep.id]: _gone, ...rest } = doc.entities;
        const mesh = { ...sweep, id: 'result', kind: 'mesh', mesh: { vertices: [], indices: [] }, brep: { op: 'solid', entity: sweep } };
        return {
          document: { ...doc, entities: { ...rest, result: mesh as never }, order: ['result'] },
          summary: 'consumed',
          affected: ['result'],
        };
      },
    });
    const context = withKernel(namedKernel());
    return { ...context, registry: (requested) => (requested === command ? (probe as never) : context.registry(requested)) };
  };

  it('renumbers names picked on a sweep that a later step consumed (a fillet leaves a mesh behind)', () => {
    const old = oldDocWith((id) => [cfd('step-8', id, ['e(f11|f12)']), picked('step-9', 'consume_a', {})]);
    expect(sweepsOf(old)).toHaveLength(1);
    const consumed = { ...old, entities: {}, order: [] };
    const result = run1(consumed, consumeContext('consume_a'));
    expect(result.error, result.summary).toBeUndefined();
    expect(refsOf(result.document, 1)).toEqual(['e(f0|f1)']);
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(result.summary).toContain('1 stored name(s) renumbered across 1 step(s)');
  });

  it('refuses a suppressed step that holds names (a replay skips it)', () => {
    const old = oldDocWith((id) => [{ ...cfd('step-9', id, ['f13']), suppressed: true }]);
    const result = run1(old);
    expect(result.error?.code).toBe('UPG_SUPPRESSED_NAMES');
    expect(result.document).toBe(old);
    expect(result.summary).toContain('step-9 (set_cfd_boundary): f13');
  });

  it('refuses names inside a recorded plan (build_project, e.g. a squash_steps result), and upgrades a plan without names', () => {
    const plan = (params: Record<string, unknown>) => (id: string) => [
      picked('step-9', 'build_project', {
        actions: [{ command: 'loop', step: { command: 'set_cfd_boundary', params: { entityId: id, ...params } } }],
      }),
    ];
    const refused = run1(oldDocWith(plan({ faceRefs: ['f13'] })));
    expect(refused.error?.code).toBe('UPG_PLAN_NAMES');
    expect(refused.summary).toContain('step-9 (build_project): set_cfd_boundary f13');
    expect(run1(oldDocWith(plan({ kind: 'wall' }))).error).toBeUndefined();
    const base = legacy(execute(createEmptyDocument(), 'sweep_profile', PARAMS).document);
    const merged = {
      ...base,
      featureHistory: [
        { id: 'step-1', name: 'build_project', params: { actions: [{ command: 'sweep_profile', params: PARAMS }] }, suppressed: false },
      ],
    };
    expect(run1(merged as CadDocument).error).toBeUndefined();
  });

  it('refuses names on a sweep whose joined faces cannot be told apart (uncapped, interchangeable)', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['f13'])]);
    const result = run1(old, withKernel(namedKernel({ uncapped: true, noSeams: true })));
    expect(result.error?.code).toBe('UPG_NAMES_UNVERIFIABLE');
    expect(result.document).toBe(old);
    expect(result.summary).toContain(`sweep '${sweepsOf(old)[0]?.id}'`);
    expect(run1(old, withKernel(namedKernel({ uncapped: true }))).error?.code).not.toBe('UPG_NAMES_UNVERIFIABLE');
  });

  it('follows a coil (made by add_coil, not sweep_profile) that a later step consumed', () => {
    const coil = legacy(execute(createEmptyDocument(), 'add_coil', { radius: 20, pitch: 10, turns: 3, sectionRadius: 2 }).document);
    expect(sweepsOf(coil)).toHaveLength(1);
    const id = sweepsOf(coil)[0]?.id as string;
    const history = [...coil.featureHistory, cfd('step-8', id, ['f3']), picked('step-9', 'consume_coil', {})];
    const result = run1({ ...coil, featureHistory: history, entities: {}, order: [] }, consumeContext('consume_coil'));
    expect(result.error, result.summary).toBeUndefined();
    expect(result.summary).toContain('fitted sweep(s) re-fitted');
    expect(result.document.sweepFaceLayout).toBe('joined');
  });

  it('renumbers names on the very step that consumes the sweep (a fillet)', () => {
    const base = oldDocWith(() => []);
    const id = sweepsOf(base)[0]?.id as string;
    const probe = defineCommand({
      name: 'fillet_edge',
      description: 'test probe',
      params: z.object({ id: z.string().describe('entity'), edgeNames: z.array(z.string()).describe('names') }),
      run: (doc): CommandResult => {
        const sweep = sweepsOf(doc)[0] as SweepEntity;
        const { [sweep.id]: _gone, ...rest } = doc.entities;
        const mesh = { ...sweep, id: 'result', kind: 'mesh', mesh: { vertices: [], indices: [] }, brep: { op: 'solid', entity: sweep } };
        return {
          document: { ...doc, entities: { ...rest, result: mesh as never }, order: ['result'] },
          summary: 'filleted',
          affected: ['result'],
        };
      },
    });
    const context = withKernel(namedKernel());
    const ctx: ExecutionContext = { ...context, registry: (name) => (name === 'fillet_edge' ? (probe as never) : context.registry(name)) };
    const doc = {
      ...base,
      featureHistory: [...base.featureHistory, picked('step-9', 'fillet_edge', { id, edgeNames: ['e(f11|f12)'] })],
      entities: {},
      order: [],
    };
    const result = run1(doc, ctx);
    expect(result.error, result.summary).toBeUndefined();
    expect((result.document.featureHistory[1]?.params as { edgeNames: string[] }).edgeNames).toEqual(['e(f0|f1)']);
  });

  it('skips a suppressed step whose pick is not on a sweep', () => {
    const old = execute(
      oldDocWith(() => []),
      'add_box',
      { size: [1, 1, 1] },
    ).document;
    const box = old.order[old.order.length - 1] as string;
    const withSuppressed = {
      ...old,
      featureHistory: [
        ...old.featureHistory,
        { ...picked('step-9', 'fillet_edge', { id: box, edgeNames: ['e(f3|f5)'] }), suppressed: true },
      ],
    };
    expect(run1(withSuppressed).error).toBeUndefined();
  });

  it('refuses a stored name in a recipe', () => {
    const old = oldDocWith(() => []);
    const withRecipe = {
      ...old,
      recipes: { r: { name: 'r', steps: [picked('r1', 'fillet_edge', { id: 'x', edgeNames: ['e(f3|f4)'] })] } },
    };
    expect(run1(withRecipe).error?.code).toBe('UPG_RECIPE_NAMES');
  });

  it('refuses a rename without an exact kernel that names faces, but upgrades a document with no name kernel-free', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['f13'])]);
    const noKernel = run1(old, withKernel(null));
    expect(noKernel.error?.code).toBe('UPG_KERNEL_REQUIRED');
    expect(noKernel.summary).toContain('1 stored name(s) would be renumbered');
    expect(noKernel.document).toBe(old);
    const unnamed = run1(old, withKernel({ ...namedKernel(), topology: () => null } as GeometryKernel));
    expect(unnamed.error?.code).toBe('UPG_KERNEL_REQUIRED');
    expect(unnamed.summary).toContain('keeps no persistent names');
    const nameless = oldDocWith((id) => [cfd('step-9', id, ['b:x+'])]);
    expect(run1(nameless, withKernel(null)).document.sweepFaceLayout).toBe('joined');
  });

  it('refuses when the kernel numbers the faces differently than assumed', () => {
    const old = oldDocWith((id) => [cfd('step-9', id, ['f13'])]);
    const wrong = namedKernel();
    const skewed = {
      ...wrong,
      topology: (handle: ShapeHandle) => {
        const topology = wrong.topology(handle) as ShapeTopology;
        const joined = (handle as unknown as { recipe: { entity: SweepEntity } }).recipe.entity.faceLayout === 'joined';
        return joined
          ? { ...topology, faces: topology.faces.map((face) => (face.name === 'f1' ? { ...face, area: 99 } : face)) }
          : topology;
      },
    } as GeometryKernel;
    const result = run1(old, withKernel(skewed));
    expect(result.error?.code).toBe('UPG_NAME_MISMATCH');
    expect(result.document).toBe(old);
  });

  it('re-fits a sweep whose faces nothing joins (round section) without renumbering', () => {
    const round = legacy(
      execute(createEmptyDocument(), 'sweep_profile', { path: PARAMS.path, smooth: true, radius: 5, twistTurns: 0.25 }).document,
    );
    expect(facesOf(round)[0]).toBeGreaterThan(0);
    const withName = { ...round, featureHistory: [...round.featureHistory, cfd('step-9', sweepsOf(round)[0]?.id as string, ['f3'])] };
    const result = run1(withName, withKernel(null));
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(refsOf(result.document, 1)).toEqual(['f3']);
    expect(facesOf(result.document)).toEqual(facesOf(round));
  });

  it('only sets the marker when the document has no fitted sweep', () => {
    const plain = legacy(execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document);
    const result = run1(plain);
    expect(result.document.sweepFaceLayout).toBe('joined');
    expect(result.summary).toContain('no stored face name and no sweep');
    expect(result.document.featureHistory.map((s) => s.name)).toEqual(['add_box']);
  });

  it('refuses an entity the history does not regenerate', () => {
    const old = oldDocWith(() => [picked('step-8', 'add_box', { size: [1, 1, 1] })]);
    const orphan = {
      ...old,
      featureHistory: old.featureHistory.filter((s) => s.name !== 'add_box'),
      entities: { ...old.entities, stray: old.entities[old.order[0] as string] as never },
    };
    expect(run1(orphan).error?.code).toBe('UPG_NOT_REGENERABLE');
    expect(run1(orphan).document).toBe(orphan);
  });

  const probeContext = (name: string, failWhen: (doc: CadDocument) => boolean): ExecutionContext => {
    const probe = defineCommand({
      name,
      description: 'test probe',
      params: z.object({}),
      run: (doc): CommandResult =>
        failWhen(doc) ? { ...noop(doc, 'probe failed'), error: commandError('PROBE', 'x') } : { ...noop(doc, 'ok') },
    });
    const context = withKernel(namedKernel());
    return { ...context, registry: (requested) => (requested === name ? (probe as never) : context.registry(requested)) };
  };
  const withProbe = (name: string): CadDocument => oldDocWith(() => [picked('step-9', name, {})]);

  it('refuses a step that fails after renaming, listing it, but not one that already failed', () => {
    const doc = withProbe('probe_after');
    const result = run1(
      doc,
      probeContext('probe_after', (d) => d.sweepFaceLayout === 'joined'),
    );
    expect(result.error).toMatchObject({ code: 'UPG_REPLAY_FAILED', ids: ['step-9'] });
    expect(result.document).toBe(doc);
    expect(
      run1(
        withProbe('probe_before'),
        probeContext('probe_before', () => true),
      ).error,
    ).toBeUndefined();
  });

  it('refuses a fitted sweep that cannot be fitted', () => {
    const old = oldDocWith(() => []);
    const sweep = sweepsOf(old)[0] as SweepEntity;
    const broken = {
      ...old,
      entities: {
        ...old.entities,
        [sweep.id]: { ...sweep, section: { shape: 'circle', radius: 60, innerRadius: 1 }, orientation: { mode: 'frenet' } },
      },
    };
    expect(run1(broken as CadDocument).error?.code).toBe('UPG_FIT_FAILED');
  });

  it('refuses when a live step needs the kernel and none is installed', () => {
    const old = oldDocWith(() => [picked('step-9', 'fillet_edge', { id: 'x', radius: 1 })]);
    const result = run1(old, withKernel(null));
    expect(result.error?.code).toBe('UPG_KERNEL_REQUIRED');
    expect(result.summary).toContain("'fillet_edge'");
  });

  it('is refused on a released PLM revision (the definition would change), document unchanged', () => {
    const sweepDoc = legacy(execute(loadSample(), 'sweep_profile', PARAMS).document);
    let doc = run(inWork({}, sweepDoc), 'submit_for_review', { at: T, by: 'u-1' }).document;
    doc = run(doc, 'create_change_order', {
      id: 'ECO-0100',
      purpose: 'initial-release',
      effectivity: [{ kind: 'serial', from: 1 }],
      at: T,
      by: 'u-1',
    }).document;
    doc = APPROVALS.reduce((next, approval) => run(next, 'record_approval', approval).document, doc);
    doc = run(doc, 'release_item', { changeOrder: 'ECO-0100', at: T, by: 'u-1' }).document;
    expect(doc.plm?.item.revisions['A']?.state).toBe('released');
    const result = execute(doc, 'upgrade_document', {}, withKernel(null));
    expect(result.error?.code).toBe('PLM_LOCKED');
    expect(result.document).toBe(doc);
  });
});

describe('upgrade_document with the mesh kernel', () => {
  beforeAll(async () => setGeometryKernel(await createManifoldKernel()), 60_000);
  afterAll(() => setGeometryKernel(null));

  it('refuses to renumber a name (the mesh kernel keeps no persistent names) and upgrades a document without names', () => {
    const named = oldDocWith((id) => [cfd('step-9', id, ['f13'])]);
    expect(execute(named, 'upgrade_document', {}).error?.code).toBe('UPG_KERNEL_REQUIRED');
    const plain = oldDocWith(() => []);
    const result = execute(plain, 'upgrade_document', {});
    expect(facesOf(result.document)).toEqual([NEW_FACES]);
  });
});
