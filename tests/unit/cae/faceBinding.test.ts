import { beforeEach, describe, expect, it } from 'vitest';
import type { GeometryKernel } from '@core/geometry/kernel';
import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument, type Vec3 } from '@core/model/types';
import type { AnalysisCase } from '@core/model/analysis';
import { followParts, lostTargets, lostTargetText } from '@cae/shared/followParts';

/** What the fake kernel says each face is called; tests rename them to lose or split one. */
let names: string[] = [];

interface Block {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Faces of an axis-aligned block: 2 * axis (low side) and 2 * axis + 1 (high side); any further name is a second piece of the last face. */
const planeOf = ({ min, max }: Block, face: number): { axis: 0 | 1 | 2; level: number } => {
  const side = Math.min(face, 5);
  const axis = Math.floor(side / 2) as 0 | 1 | 2;
  return { axis, level: side % 2 === 0 ? min[axis] : max[axis] };
};
const middle = (block: Block, face: number): Vec3 => {
  const { axis, level } = planeOf(block, face);
  return [0, 1, 2].map((i) => (i === axis ? level : (block.min[i]! + block.max[i]!) / 2 + (face > 5 ? 1 : 0))) as unknown as Vec3;
};

const blockKernel = {
  name: 'fake',
  supports: () => true,
  evaluate: (recipe: { entity: { size: Vec3; position: Vec3 } }): Block => {
    const { size, position } = recipe.entity;
    return {
      min: position.map((at, i) => at - size[i]! / 2) as unknown as Vec3,
      max: position.map((at, i) => at + size[i]! / 2) as unknown as Vec3,
    };
  },
  topology: () => ({ edges: [], faces: names.map((name, index) => ({ index, name })) }),
  faceQuery: {
    distance: (block: Block, points: Vec3[]) =>
      points.map((point) => {
        const gaps = [0, 1, 2, 3, 4, 5].map((face) => {
          const { axis, level } = planeOf(block, face);
          return Math.abs(point[axis] - level);
        });
        const distance = Math.min(...gaps);
        return { distance, signed: distance, face: gaps.indexOf(distance) };
      }),
    faceContains: (block: Block, face: number, point: Vec3) => {
      const { axis, level } = planeOf(block, face);
      return Math.abs(point[axis] - level) < 1e-9 && [0, 1, 2].every((i) => point[i]! >= block.min[i]! && point[i]! <= block.max[i]!);
    },
    faceDetails: (block: Block) =>
      names.map((_, index) => ({
        index,
        samples: index === 0 ? [] : [middle(block, index), [1e6, 1e6, 1e6]],
        centroid: middle(block, index),
      })),
  },
} as unknown as GeometryKernel;

const FACES = ['b:x-', 'b:x+', 'b:y-', 'b:y+', 'b:z-', 'b:z+'];

describe('conditions follow the faces they were put on', () => {
  let doc: CadDocument;
  let part = '';
  let study = '';
  const exact = { ...defaultContext(), kernel: blockKernel };
  const run = (name: string, params: Record<string, unknown>, ctx = exact): { id: string; summary: string } => {
    const before = JSON.stringify(doc);
    const input = doc;
    const done = execute(doc, name, params, ctx);
    expect(done.rejected, done.summary).not.toBe(true);
    expect(JSON.stringify(input)).toBe(before);
    doc = done.document;
    return { id: done.affected[0] ?? '', summary: done.summary };
  };
  const theCase = (): AnalysisCase => doc.analysis!.cases[study]!;
  const target = (point: Vec3): Record<string, unknown> => ({ target: { entityId: part, facesNear: [point] } });
  const setUp = (analysisType: string): void => {
    names = [...FACES];
    doc = createEmptyDocument();
    part = run('add_box', { size: [100, 20, 10], position: [0, 0, 0] }).id;
    study = run('create_analysis', { name: 's', analysisType }).id;
    run('set_part_idealization', { analysisId: study, entityId: part });
  };
  const resize = (length: number): string =>
    run('edit_step_params', { stepId: doc.featureHistory[0]!.id, params: { size: [length, 20, 10], position: [0, 0, 0] } }).summary;

  beforeEach(() => setUp('static'));

  it('records the names and moves support and load with the part', () => {
    const held = run('add_fea_constraint', { analysisId: study, name: 'held', kind: 'fixed', ...target([-50, 1, 1]) }).id;
    const push = run('add_fea_load', { analysisId: study, name: 'push', kind: 'pressure', magnitude: 1, ...target([50, 2, 3]) }).id;
    expect(theCase().loads[push]?.target?.faceNames).toEqual(['b:x+']);
    expect(doc.featureHistory.at(-1)?.params).toMatchObject({ faceNames: ['b:x+'] });
    resize(160);
    expect(theCase().loads[push]?.target?.facesNear).toEqual([[80, 0, 0]]);
    expect(theCase().constraints[held]?.target.facesNear).toEqual([[-80, 0, 0]]);
  });

  it('a new target of an update is bound again; an update without one keeps the binding', () => {
    const held = run('add_fea_constraint', { analysisId: study, name: 'held', kind: 'fixed', ...target([-50, 1, 1]) }).id;
    const push = run('add_fea_load', { analysisId: study, name: 'push', kind: 'force', vector: [0, 0, 1], ...target([50, 2, 3]) }).id;
    run('update_fea_constraint', { analysisId: study, constraintId: held, ...target([1, 10, 1]) });
    run('update_fea_load', { analysisId: study, loadId: push, ...target([1, 1, 5]) });
    run('update_fea_load', { analysisId: study, loadId: push, vector: [0, 0, 2] });
    run('update_fea_constraint', { analysisId: study, constraintId: held, name: 'wall' });
    expect(theCase().constraints[held]?.target.faceNames).toEqual(['b:y+']);
    expect(theCase().loads[push]?.target?.faceNames).toEqual(['b:z+']);
  });

  it('heat conditions follow too', () => {
    setUp('heat_steady');
    const hot = run('add_thermal_bc', {
      analysisId: study,
      name: 'hot',
      kind: 'temperature',
      value: 80,
      unit: 'degC',
      ...target([50, 2, 3]),
    }).id;
    const pointOf = (): unknown => {
      const bc = theCase().thermal?.bcs[hot]?.bc;
      return bc !== undefined && 'target' in bc ? bc.target : undefined;
    };
    resize(160);
    expect(pointOf()).toMatchObject({ faceNames: ['b:x+'], facesNear: [[80, 0, 0]] });
    run('update_thermal_bc', { analysisId: study, bcId: hot, ...target([1, 1, 5]) });
    expect(pointOf()).toMatchObject({ faceNames: ['b:z+'] });
    const generated = run('add_thermal_bc', {
      analysisId: study,
      name: 'g',
      kind: 'heat_generation',
      value: 1,
      unit: 'W/m^3',
      entityId: part,
    });
    expect(generated.id).not.toBe('');
    names = FACES.map((name) => (name === 'b:z+' ? 'b:z2' : name));
    expect(lostTargets(doc, theCase(), blockKernel)).toEqual([{ id: hot, name: 'hot', entityId: part, count: 1 }]);
  });

  it('a recorded condition edited onto another face goes there, for supports, loads and heat', () => {
    const edited = (recordStep: string, near: Vec3): Record<string, unknown> => {
      const step = doc.featureHistory.filter(({ name }) => name === recordStep).at(-1)!;
      const params = step.params as { target: object; faceNames?: string[] };
      expect(params.faceNames).toEqual(['b:x-']);
      run('edit_step_params', { stepId: step.id, params: { ...params, target: { ...params.target, facesNear: [near] } } });
      return doc.featureHistory.find(({ id }) => id === step.id)!.params as Record<string, unknown>;
    };
    run('add_fea_constraint', { analysisId: study, name: 'held', kind: 'fixed', ...target([-50, 1, 1]) });
    expect(edited('add_fea_constraint', [50, 1, 1])).toMatchObject({ faceNames: ['b:x+'] });
    expect(Object.values(theCase().constraints)[0]?.target).toMatchObject({ faceNames: ['b:x+'], facesNear: [[50, 1, 1]] });
    run('add_fea_load', { analysisId: study, name: 'push', kind: 'pressure', magnitude: 1, ...target([-50, 2, 3]) });
    edited('add_fea_load', [1, 1, 5]);
    expect(Object.values(theCase().loads)[0]?.target).toMatchObject({ faceNames: ['b:z+'], facesNear: [[1, 1, 5]] });
    // the edited support follows its new face when the part is resized
    resize(160);
    expect(Object.values(theCase().constraints)[0]?.target.facesNear).toEqual([[80, 0, 0]]);
    // the names still win when the target itself was not touched
    const support = doc.featureHistory.find(({ name }) => name === 'add_fea_constraint')!;
    run('edit_step_params', { stepId: support.id, params: { ...(support.params as object), name: 'renamed' } });
    expect(Object.values(theCase().constraints)[0]).toMatchObject({ name: 'renamed', target: { faceNames: ['b:x+'] } });
  });

  it('says when the names given do not match the points', () => {
    const added = run('add_fea_constraint', { analysisId: study, name: 'c', kind: 'fixed', ...target([50, 1, 1]), faceNames: ['a', 'b'] });
    expect(added.summary).toContain('faceNames ignored: 2 name(s) for 1 point(s)');
  });

  it('a lost face keeps its point, warns, and is an error of check_analysis', () => {
    const push = run('add_fea_load', { analysisId: study, name: 'push', kind: 'pressure', magnitude: 1, ...target([50, 2, 3]) }).id;
    names = FACES.map((name) => (name === 'b:x+' ? 'other' : name));
    const moved = run('move_entities', { ids: [part], delta: [5, 0, 0] });
    expect(moved.summary).toContain('no longer on');
    expect(theCase().loads[push]?.target?.facesNear).toEqual([[50, 2, 3]]);
    const checked = execute(doc, 'check_analysis', { analysisId: study }, exact).data as { items: { code: string }[] };
    expect(checked.items.map((item) => item.code)).toContain('FEA_TARGET_FACE_LOST');
    expect(lostTargetText({ id: 'a', name: 'push', entityId: part, count: 2 })).toContain('2 faces');
  });

  it('a split face keeps the nearest piece and says so', () => {
    const push = run('add_fea_load', { analysisId: study, name: 'push', kind: 'pressure', magnitude: 1, ...target([1, 2, 5]) }).id;
    names = [...FACES.slice(0, 5), 'b:z+#1', 'b:z+#2'];
    expect(run('move_entities', { ids: [part], delta: [0, 0, 5] }).summary).toContain('now several faces');
    expect(theCase().loads[push]?.target?.facesNear?.[0]?.[2]).toBe(10);
    expect(lostTargets(doc, theCase(), blockKernel)).toEqual([]);
  });

  it('without names (mesh kernel, no kernel, a point off the part) the target stays points only', () => {
    const add = (ctx: typeof exact, point: Vec3): unknown => {
      const { id } = run('add_fea_constraint', { analysisId: study, name: 'c', kind: 'fixed', ...target(point) }, ctx);
      return theCase().constraints[id]?.target;
    };
    expect(add({ ...exact, kernel: null as unknown as GeometryKernel }, [50, 1, 1])).not.toHaveProperty('faceNames');
    expect(add(exact, [30, 1, 1])).not.toHaveProperty('faceNames');
    names = [];
    expect(add(exact, [50, 1, 1])).not.toHaveProperty('faceNames');
    expect(lostTargets(doc, theCase(), null)).toEqual([]);
  });

  it('nothing is looked up when the part did not change', () => {
    run('add_fea_constraint', { analysisId: study, name: 'held', kind: 'fixed', ...target([-50, 1, 1]) });
    const other = execute(doc, 'add_box', { size: [1, 1, 1] }, exact).document;
    expect(followParts(doc, other, blockKernel).document).toBe(other);
    expect(followParts(doc, { ...doc, entities: { ...doc.entities } }, null).notes).toEqual([]);
    const gone = { ...doc, entities: {} };
    expect(followParts(doc, gone, blockKernel).document).toBe(gone);
  });
});
