import { describe, expect, it } from 'vitest';
import type { AnalysisCase } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { execute } from '@core/commands/registry';
import { bodyBox, boxReference, flowGrid, isCoarse, stepLimit } from '@ui/panels/flow/flowReference';
import { studyVerdict } from '@ui/panels/analysis/AnalysisVerdict';
import { obviousParts, partsWithoutMaterial, partStudyActions, studySolids } from '@ui/studies/partStudy';
import { conditionActions, conditionProblem, loadVectorOn, type ConditionDraft, type PickedFace } from '@ui/studies/pickedConditions';
import { STUDY_MATERIALS, hasProperty, materialActions, type CommandAction } from '@ui/studies/studyMaterials';
import { listStudies } from '@ui/studies/studyList';
import { studyFaceAt } from '@ui/viewport/3d/studyPick/studyFace';

const build = (doc: CadDocument, actions: CommandAction[]): CadDocument => {
  const result = execute(doc, 'build_project', { actions });
  expect(result.document, result.summary).not.toBe(doc);
  return result.document;
};
const boxes = (count: number): CadDocument => {
  let doc = createEmptyDocument();
  for (let i = 0; i < count; i++) doc = execute(doc, 'add_box', { size: [40, 20, 10], position: [i * 100, 0, 0] }).document;
  return { ...doc, selection: [] };
};
const studyOf = (doc: CadDocument): AnalysisCase => Object.values(doc.analysis!.cases)[0]!;
const draft: ConditionDraft = { support: 'fixed', load: 'force', direction: 'into', thermal: 'temperature', amount: 100, ambient: 20 };

/** The top and bottom faces of a box, picked by a ray from above and below. */
function faces(doc: CadDocument, id: string): { top: PickedFace; bottom: PickedFace } {
  const entity = doc.entities[id] as Entity;
  const [x, y] = entity.position;
  const top = studyFaceAt([entity], { origin: [x + 3, y + 2, 500], direction: [0, 0, -1] });
  const bottom = studyFaceAt([entity], { origin: [x + 3, y + 2, -500], direction: [0, 0, 1] });
  return { top: top!, bottom: bottom! };
}

describe('study materials', () => {
  it('every preset is accepted, feeds a stress and a heat run, and is defined once', () => {
    for (const material of STUDY_MATERIALS) {
      const start = boxes(1);
      const doc = build(start, materialActions(start, material, start.order));
      expect(doc.entities[doc.order[0]!]?.materialId).toBe(material.id);
      expect(hasProperty(doc, material.id, 'E'), material.id).toBe(true);
      expect(hasProperty(doc, material.id, 'k'), material.id).toBe(true);
      expect(materialActions(doc, material, doc.order).map((a) => a.command)).toEqual(['assign_material']);
    }
  });
  it('no material, or an unknown one, has no property', () => {
    expect(hasProperty(createEmptyDocument(), undefined, 'E')).toBe(false);
    expect(hasProperty(createEmptyDocument(), 'nope', 'E')).toBe(false);
  });
});

describe('part studies', () => {
  it('starts on the only solid, on the selected ones, or asks', () => {
    const one = boxes(1);
    expect(obviousParts(one)).toEqual(one.order);
    const two = boxes(2);
    expect(studySolids(two)).toEqual(two.order);
    expect(obviousParts(two)).toEqual([]);
    expect(obviousParts({ ...two, selection: [two.order[1]!] })).toEqual([two.order[1]]);
  });
  it.each(['static', 'modal', 'buckling', 'heat_steady'] as const)('sets up a %s study in one step with a mesh size', (type) => {
    const start = boxes(1);
    const doc = build(start, partStudyActions(start, type, start.order));
    const study = studyOf(doc);
    expect(study.type).toBe(type);
    expect(Object.keys(study.parts)).toEqual(start.order);
    expect(study.mesh.globalSize).toBeGreaterThan(0);
    expect(study.mesh.globalSize).toBeLessThan(5);
    expect(partsWithoutMaterial(doc, study)).toEqual(start.order);
    const ready = build(doc, materialActions(doc, STUDY_MATERIALS[0]!, start.order));
    expect(partsWithoutMaterial(ready, studyOf(ready))).toEqual([]);
    expect(listStudies(ready)).toMatchObject([{ panel: 'analysis', status: { text: 'Set-up' } }]);
  });
});

describe('picked faces', () => {
  const start = boxes(2);
  const doc = build(start, partStudyActions(start, 'static', start.order));
  const [first, second] = start.order as [string, string];

  it('reads the face under the pointer with its area and outward normal', () => {
    const { top, bottom } = faces(doc, first);
    expect(top.area).toBeCloseTo(800);
    // The middle of the face, wherever it was clicked: the load arrow stands there.
    const [cx, cy] = doc.entities[first]!.position;
    expect([top.point[0] - cx, top.point[1] - cy]).toEqual([bottom.point[0] - cx, bottom.point[1] - cy]);
    const bounds = entityBoundsInDoc(doc, doc.entities[first]!);
    expect(top.point[0]).toBeCloseTo((bounds.min[0] + bounds.max[0]) / 2);
    expect(top.point[1]).toBeCloseTo((bounds.min[1] + bounds.max[1]) / 2);
    expect(top.normal[2]).toBeCloseTo(1);
    expect(bottom.normal[2]).toBeCloseTo(-1);
    expect(studyFaceAt([doc.entities[first]!], { origin: [0, 500, 500], direction: [0, 0, 1] })).toBeNull();
  });
  it('one support per part, over all its faces', () => {
    const a = faces(doc, first);
    const actions = conditionActions(studyOf(doc), 'support', [a.top, a.bottom, faces(doc, second).top], draft);
    const held = studyOf(build(doc, actions));
    expect(held.constraintOrder).toHaveLength(2);
  });
  it('a force into the faces keeps its total, split by area, and points into each face', () => {
    const picked = [faces(doc, first).top, faces(doc, second).top];
    const loaded = studyOf(build(doc, conditionActions(studyOf(doc), 'load', picked, draft)));
    const vectors = loaded.loadOrder.map((id) => (loaded.loads[id] as unknown as { vector: number[] }).vector);
    expect(vectors).toHaveLength(2);
    expect(vectors.reduce((sum, v) => sum + v[2]!, 0)).toBeCloseTo(-100);
    expect(loadVectorOn(picked[0]!, 'out')[2]).toBeCloseTo(1);
    expect(loadVectorOn(picked[0]!, '-x')).toEqual([-1, 0, 0]);
  });
  it('pressure and own weight are accepted', () => {
    const { top } = faces(doc, first);
    const pressed = build(doc, conditionActions(studyOf(doc), 'load', [top], { ...draft, load: 'pressure', amount: 2 }));
    const heavy = build(pressed, conditionActions(studyOf(pressed), 'load', [], { ...draft, load: 'gravity' }));
    expect(studyOf(heavy).loadOrder).toHaveLength(2);
  });
  it('every thermal condition is accepted', () => {
    let heat = build(start, partStudyActions(start, 'heat_steady', [first]));
    for (const thermal of ['temperature', 'surface_flux', 'film'] as const) {
      const face = thermal === 'temperature' ? faces(heat, first).top : faces(heat, first).bottom;
      heat = build(heat, conditionActions(studyOf(heat), 'thermal', [face], { ...draft, thermal }));
    }
    expect(Object.keys(studyOf(heat).thermal?.bcs ?? {})).toHaveLength(3);
  });
  it('says what is missing', () => {
    const { top } = faces(doc, first);
    expect(conditionProblem('support', [], draft)).toMatch(/Click a face/);
    expect(conditionProblem('support', [top], draft)).toBeNull();
    expect(conditionProblem('load', [], { ...draft, load: 'gravity' })).toBeNull();
    expect(conditionProblem('load', [top], { ...draft, amount: 0 })).toMatch(/above 0/);
    expect(conditionProblem('load', [top], { ...draft, amount: NaN })).toMatch(/number/);
    expect(conditionProblem('thermal', [top], { ...draft, amount: -5 })).toBeNull();
    expect(conditionProblem('thermal', [top], { ...draft, thermal: 'film', ambient: NaN })).toMatch(/air temperature/);
  });
});

describe('picked curved and holed faces', () => {
  it('keeps the point on the face of a cylinder', () => {
    const doc = execute(createEmptyDocument(), 'add_cylinder', { radius: 10, height: 40 }).document;
    const entity = doc.entities[doc.order[0]!]!;
    const { min, max } = entityBoundsInDoc(doc, entity);
    const middle = (min[2] + max[2]) / 2;
    const side = studyFaceAt([entity], { origin: [500, 0.1, middle + 1], direction: [-1, 0, 0] })!;
    expect(Math.hypot(side.point[0], side.point[1])).toBeGreaterThan(9);
  });
});

describe('study verdict', () => {
  const start = boxes(1);
  const bare = build(start, partStudyActions(start, 'static', start.order));
  const doc = build(bare, materialActions(bare, STUDY_MATERIALS[0]!, start.order));
  const withResults = (type: AnalysisCase['type'], results: object): AnalysisCase =>
    ({ ...studyOf(doc), type, results: { loadCases: [], ...results } }) as unknown as AnalysisCase;
  const stressed = (value: number): AnalysisCase => withResults('static', { loadCases: [{ maxVonMises: { value } }] });

  it('compares the peak stress with the yield strength', () => {
    expect(studyVerdict(doc, stressed(47))).toMatchObject({ tone: 'ok', answer: 'Yes, it holds' });
    expect(studyVerdict(doc, stressed(47))?.detail).toContain('Safety factor 5');
    expect(studyVerdict(doc, stressed(200))).toMatchObject({ tone: 'warn' });
    expect(studyVerdict(doc, stressed(300))).toMatchObject({ tone: 'bad' });
  });
  it('does not promise anything while a check of the case fails', () => {
    expect(studyVerdict(doc, stressed(47), 1)).toMatchObject({ tone: 'warn', answer: 'Not certain yet: a check failed' });
    expect(studyVerdict(doc, stressed(300), 1)).toMatchObject({ tone: 'bad', answer: 'No, it would bend for good' });
    expect(studyVerdict(doc, stressed(47), 1)?.detail).toContain('See Checks');
  });
  it('gives no yes or no without a yield strength or a result', () => {
    expect(studyVerdict(bare, stressed(47))).toMatchObject({ tone: 'info' });
    expect(studyVerdict(doc, studyOf(doc))).toBeNull();
  });
  it('answers buckling, vibration and heat', () => {
    expect(studyVerdict(doc, withResults('buckling', { bucklingFactors: [-4, 0.8] }))).toMatchObject({ tone: 'bad' });
    expect(studyVerdict(doc, withResults('buckling', { bucklingFactors: [6] }))).toMatchObject({ tone: 'ok' });
    expect(studyVerdict(doc, withResults('modal', { frequenciesHz: [0.0001, 120] }))?.answer).toContain('120 Hz');
    expect(
      studyVerdict(doc, withResults('heat_steady', { thermal: { maxT: { value: 80 }, minT: { value: 21 }, temperatureScale: 'C' } }))
        ?.answer,
    ).toContain('80');
  });
});

describe('flow reference', () => {
  it('takes the frontal area and length of the box around the solids, in metres', () => {
    const doc = boxes(1);
    const reference = boxReference(bodyBox(doc, doc.order)!);
    expect(reference.areaM2).toBeGreaterThan(0);
    expect(reference.areaM2 / (reference.lengthM * reference.lengthM)).toBeCloseTo((20 * 10) / (40 * 40));
    expect(bodyBox(doc, [])).toBeNull();
  });
  it('proposes a uniform grid that fits the machine, around the whole body', () => {
    const doc = boxes(1);
    const body = bodyBox(doc, doc.order)!;
    const { lengthM } = boxReference(body);
    const cellsOf = (detail: 'quick' | 'detailed'): number => {
      const { cellsPerReferenceLength, domain } = flowGrid(body, lengthM, detail);
      const { min, max } = domain.box;
      for (const axis of [0, 1, 2] as const) {
        expect(min[axis]).toBeLessThan(body.min[axis]);
        expect(max[axis]).toBeGreaterThan(body.max[axis]);
      }
      const cell = lengthM / cellsPerReferenceLength;
      return ((max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2])) / (cell * cell * cell);
    };
    const flowCase = { ...flowGrid(body, lengthM, 'quick'), reference: { areaM2: 1, lengthM } } as unknown as Parameters<
      typeof stepLimit
    >[0];
    const steps = stepLimit(flowCase)!;
    expect(steps).toBeGreaterThan(3000);
    expect(steps).toBeLessThan(50_000);
    expect(isCoarse(flowCase)).toBe(flowCase.cellsPerReferenceLength! < 32);
    expect(cellsOf('quick')).toBeLessThanOrEqual(5e5);
    expect(cellsOf('detailed')).toBeGreaterThan(5e6);
    expect(cellsOf('detailed')).toBeLessThanOrEqual(1.2e7);
  });
});
