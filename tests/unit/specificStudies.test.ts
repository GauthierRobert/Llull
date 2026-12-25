import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { partStudyActions } from '@ui/studies/partStudy';
import { newConditionActions, type ConditionDraft, type PickedFace } from '@ui/studies/pickedConditions';
import { readAnswers, SPECIFIC_STUDIES, type SpecificStudy } from '@ui/studies/specificStudyList';
import { materialActions, STUDY_MATERIALS } from '@ui/studies/studyMaterials';

const BAR = { size: [100, 20, 20], position: [0, 0, 50] };
/** A bar as each study wants to find it: with a yield point, with a creep law, standing on a print plate. */
function modelFor(type: SpecificStudy['type']): CadDocument {
  const material = STUDY_MATERIALS.find(({ id }) => id === 'steel_s235')!;
  let doc = execute(createEmptyDocument(), 'add_box', BAR).document;
  if (type === 'am_build_distortion') doc = execute(doc, 'add_box', { size: [120, 40, 10], position: [0, 0, 35] }).document;
  if (type === 'nonlinear_static' || type === 'creep')
    doc = execute(doc, 'build_project', { actions: materialActions(doc, material, doc.order) }).document;
  if (type !== 'creep') return doc;
  const record = { basis: 'typical', source: { citation: 'test input' } };
  const actions = [
    {
      command: 'add_material_model',
      params: {
        material: 'steel_s235',
        id: 'el',
        model: { kind: 'elastic_isotropic', E: { value: 210, unit: 'GPa' }, nu: { value: 0.3, unit: '1' } },
        ...record,
      },
    },
    {
      command: 'add_material_model',
      params: {
        material: 'steel_s235',
        id: 'cr',
        model: { kind: 'creep_norton', A: 1e-12, n: 3, m: 0, stressUnit: 'MPa', timeUnit: 'h', hardening: 'time' },
        ...record,
      },
    },
    {
      command: 'define_constitutive_set',
      params: { material: 'steel_s235', set: { id: 'c', elastic: 'el', creep: 'cr' }, makeDefault: true },
    },
  ];
  const result = execute(doc, 'build_project', { actions });
  expect(result.document, result.summary).not.toBe(doc);
  return result.document;
}
const studyOf = (type: SpecificStudy['type']): SpecificStudy => SPECIFIC_STUDIES.find((study) => study.type === type)!;
/** One plausible number for every question. */
const typedFor = (study: SpecificStudy): Record<string, number> =>
  Object.fromEntries(study.questions.map(({ key, start }) => [key, start === '' ? 2 : Number(start)]));

function setUp(study: SpecificStudy, typed = typedFor(study)): { document: CadDocument; analysisId: string } {
  const doc = modelFor(study.type);
  const parts = doc.order.slice(0, 1);
  const answers = readAnswers(study, typed);
  if (typeof answers === 'string') throw new Error(answers);
  expect(study.lacks?.(doc, parts) ?? null).toBeNull();
  const result = execute(doc, 'build_project', {
    actions: [...partStudyActions(doc, study.type, parts, study.params?.(answers)), ...(study.setUp?.(answers, doc, parts) ?? [])],
  });
  expect(result.document, result.summary).not.toBe(doc);
  return { document: result.document, analysisId: result.document.analysis?.caseOrder[0] ?? '' };
}

/** What is still open after the questions: only what the study panel asks by clicking (material, supports, loads, heat, mesh). */
const CLICKED_LATER = new Set([
  'FEA_MATERIAL_MISSING',
  'FEA_NO_CONSTRAINTS',
  'FEA_MESH_MISSING',
  'THM_MATERIAL_NO_K',
  'THM_NO_HEAT_PATH',
  'TMC_MATERIAL_NO_CTE',
  // the first load brings its steps, below
  'NLS_NO_STEPS',
]);

describe('special studies', () => {
  it.each(SPECIFIC_STUDIES.map((study) => [study.type, study] as const))('%s is complete after its questions', (_, study) => {
    const { document, analysisId } = setUp(study);
    const { items } = execute(document, 'check_analysis', { analysisId }).data as { items: { code: string; severity: string }[] };
    const open = items.filter(({ severity }) => severity === 'error').map(({ code }) => code);
    expect(open.filter((code) => !CLICKED_LATER.has(code))).toEqual([]);
  });

  it('a drop from 1 m reaches the floor under the part at 4.43 m/s', () => {
    const study = SPECIFIC_STUDIES.find(({ type }) => type === 'explicit_dynamics');
    const { document } = setUp(study!, { height: 1 });
    const explicit = JSON.stringify(document.analysis?.cases);
    expect(explicit).toMatch(/-4\.42\d+|-4428\.\d+/);
    expect(explicit).toContain('"point":[0,0,40]');
  });

  it('the first load of a permanent-bending study pushes, then lets go; the part yields at its nominal strength', () => {
    const { document, analysisId } = setUp(studyOf('nonlinear_static'));
    const study = document.analysis!.cases[analysisId]!;
    const face: PickedFace = { entityId: document.order[0]!, point: [0, 0, 60], normal: [0, 0, 1], area: 2000, region: [0] };
    const draft: ConditionDraft = { support: 'fixed', load: 'force', direction: 'into', thermal: 'temperature', amount: 100, ambient: 20 };
    const actions = newConditionActions(study, 'load', [face], draft);
    const loaded = execute(document, 'build_project', { actions });
    const after = loaded.document.analysis!.cases[analysisId]!;
    expect(
      after.nonlinear!.stepOrder.map((id) => after.nonlinear!.steps[id]!.multipliers),
      loaded.summary,
    ).toEqual([{ LC1: 1 }, { LC1: 0 }]);
    expect(newConditionActions(after, 'load', [face], draft)).toHaveLength(1);
    expect(newConditionActions(study, 'support', [face], draft)).toHaveLength(1);
    expect(Object.values(after.nonlinear!.constitutiveSets)).toEqual(['study_yielding']);
    const codes = (execute(loaded.document, 'check_analysis', { analysisId }).data as { items: { code: string }[] }).items;
    expect(codes.map(({ code }) => code)).not.toContain('NLS_NO_STEPS');
  });

  it('permanent bending uses the strength the document states, not the handbook value of the same name', () => {
    let doc = modelFor('nonlinear_static');
    const set = (property: string, value: number, unit: string): void => {
      const params = {
        material: 'steel_s235',
        id: `${property}.typical`,
        property,
        value,
        unit,
        basis: 'typical',
        source: { citation: 'mill cert' },
        preferred: true,
        replace: true,
      };
      const result = execute(doc, 'set_material_property', params);
      expect(result.document, result.summary).not.toBe(doc);
      doc = result.document;
    };
    set('Fty', 120, 'MPa');
    set('E', 60, 'GPa');
    const study = studyOf('nonlinear_static');
    expect(study.lacks?.(doc, doc.order)).toBeNull();
    const text = JSON.stringify(study.setUp?.(readAnswers(study, {}) as Record<string, number>, doc, doc.order));
    expect(text).toContain('"yieldStress":{"value":120,"unit":"MPa"}');
    expect(text).toContain('"E":{"value":60,"unit":"GPa"}');
    expect(text).toContain('mill cert');
  });

  it('says what the part lacks', () => {
    const bare = modelFor('explicit_dynamics');
    const lacks = (type: SpecificStudy['type']): string => studyOf(type).lacks?.(bare, bare.order) ?? '';
    expect(lacks('nonlinear_static')).toContain('one yield strength');
    expect(lacks('creep')).toContain('a material with a creep law');
    expect(lacks('am_build_distortion')).toBe('Add the base plate: a solid the part stands on.');
    expect(lacks('random_response')).toBe('');
    const ball = execute(createEmptyDocument(), 'add_sphere', { radius: 10 }).document;
    expect(studyOf('random_response').lacks?.(ball, ball.order)).toContain('flat underside');
  });

  it('says which answer is missing or impossible', () => {
    const hot = SPECIFIC_STUDIES.find(({ type }) => type === 'thermo_static')!;
    expect(readAnswers(hot, { free: 20, temperature: undefined })).toBe('Fill in: Temperature it gets to (°C).');
    expect(readAnswers(hot, { free: 20, temperature: -300 })).toBe('Nothing is colder than -273.15 °C.');
    expect(readAnswers(hot, { free: 20, temperature: -40 })).toEqual({ free: 20, temperature: -40 });
    const drop = SPECIFIC_STUDIES.find(({ type }) => type === 'explicit_dynamics')!;
    expect(readAnswers(drop, { height: 0 })).toBe('Fill in: It falls from (m).');
  });
});
