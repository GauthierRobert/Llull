import { describe, expect, it } from 'vitest';
import type { AnalysisCase } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument, type Entity } from '@core/model/types';
import { entityBoundsInDoc } from '@core/geometry/bounds';
import { execute } from '@core/commands/registry';
import { bodyBox, boxReference, flowGrid, isCoarse, solverTakes, stepLimit } from '@ui/panels/flow/flowReference';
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
  it('completes a material of that name that lacks what the study needs, and keeps its own values', () => {
    const abs = STUDY_MATERIALS.find((material) => material.id === 'abs')!;
    const start = boxes(1);
    const bare = build(start, [{ command: 'create_material', params: { name: 'abs', density: 1.1, color: '#112233' } }]);
    expect(hasProperty(bare, 'abs', 'E')).toBe(false);
    const own = build(bare, [
      {
        command: 'set_material_property',
        params: { material: 'abs', property: 'nu', value: 0.4, unit: '1', basis: 'typical', source: { citation: 'x' } },
      },
    ]);
    const doc = build(own, materialActions(own, abs, own.order));
    expect(hasProperty(doc, 'abs', 'E')).toBe(true);
    expect(hasProperty(doc, 'abs', 'k')).toBe(true);
    expect(doc.materials['abs']?.density).toBe(own.materials['abs']?.density);
    expect(doc.materials['abs']?.propertyModels?.filter((model) => model.property === 'nu')).toHaveLength(1);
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
    // Results recorded for another state of the model are not "Solved".
    const solved = studyOf(ready);
    const old = { ...solved, meshSummary: { inputHash: 'other' }, results: { loadCases: [] } } as unknown as AnalysisCase;
    const outdated = { ...ready, analysis: { ...ready.analysis!, cases: { [solved.id]: old } } };
    expect(listStudies(outdated)[0]?.status.text).toBe('Out of date');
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
  const required = (ultimate: number, yieldFactor: number, value: number): AnalysisCase => ({
    ...stressed(value),
    factors: { ultimate, yield: yieldFactor, extra: [] },
  });
  it('answers against the safety factor the study asks for', () => {
    // Steel, yields at 250 MPa: 1.67 at 150 MPa.
    const missed = studyVerdict(doc, required(2, 2, 150));
    expect(missed).toMatchObject({ tone: 'bad', answer: 'Does not meet the required safety factor' });
    expect(missed?.detail).toContain('against bending for good, 2 is required');
    expect(studyVerdict(doc, required(1.5, 1.2, 150))).toMatchObject({ tone: 'ok' });
    // Breaking asks for more than bending for good.
    expect(studyVerdict(doc, required(4, 1, 150))?.detail).toContain('against breaking, 4 is required');
    // The margins found it (another allowable, another region): the answer is no, not "uncertain".
    const item = { code: 'FEA_MS_NEGATIVE', severity: 'error' } as const;
    expect(studyVerdict(doc, stressed(47), [item])).toMatchObject({ tone: 'bad', answer: 'Does not meet the required safety factor' });
  });
  it('gives no yes or no on a peak at a sharp inner corner', () => {
    const item = { code: 'FEA_PEAK_AT_SHARP_CORNER', severity: 'warning' } as const;
    for (const value of [47, 300]) expect(studyVerdict(doc, stressed(value), [item])?.answer).toMatch(/peak is at a sharp inner corner/);
  });
  it('says that a free part only drifted when no vibration was computed', () => {
    const free = studyVerdict(doc, withResults('modal', { frequenciesHz: [0, 0, 0.001, 0.001, 0.002, 0.002] }));
    expect(free).toMatchObject({ tone: 'warn', answer: 'No vibration found yet' });
  });
  const failed = { code: 'FEA_MESH_INADEQUATE', severity: 'error' } as const;
  it('does not promise anything while a check of the case fails', () => {
    expect(studyVerdict(doc, stressed(47), [failed])).toMatchObject({ tone: 'warn', answer: 'Not certain yet: a check failed' });
    expect(studyVerdict(doc, stressed(300), [failed])).toMatchObject({ tone: 'bad', answer: 'No, it would bend for good' });
    expect(studyVerdict(doc, stressed(47), [failed])?.detail).toContain('See Checks');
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

describe('a grid for any shape', () => {
  const sized = (x: number, y: number, z: number): { min: [number, number, number]; max: [number, number, number] } => ({
    min: [0, 0, 0],
    max: [x, y, z],
  });
  const shapes: Record<string, [number, number, number]> = {
    'short wing': [1, 4, 0.2],
    wing: [1, 10, 0.1],
    mast: [0.3, 0.3, 3],
    'plate facing the air': [0.02, 1, 1],
    'plate along the air': [1, 1, 0.01],
    train: [40, 3, 4],
  };
  for (const [name, sides] of Object.entries(shapes))
    for (const detail of ['quick', 'detailed'] as const)
      it(`the solver takes the ${detail} grid of a ${name}`, () => {
        const body = sized(...sides);
        const { lengthM } = boxReference(body);
        const { cellsPerReferenceLength, domain } = flowGrid(body, lengthM, detail);
        expect(cellsPerReferenceLength).toBeGreaterThanOrEqual(8);
        expect(solverTakes(domain.box, lengthM / cellsPerReferenceLength)).toBe(true);
        for (const axis of [0, 1, 2] as const) {
          expect(domain.box.min[axis]).toBeLessThan(body.min[axis]);
          expect(domain.box.max[axis]).toBeGreaterThan(body.max[axis]);
        }
      });
  it('says when no grid fits', () => {
    const body = sized(0.01, 0.01, 10);
    const { lengthM } = boxReference(body);
    const { cellsPerReferenceLength, domain } = flowGrid(body, lengthM, 'quick');
    expect(solverTakes(domain.box, lengthM / cellsPerReferenceLength / 8)).toBe(false);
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
