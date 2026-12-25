import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { AnalysisCase } from '@core/model/analysis';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { canPin, draftOf, editActions, editProblem } from '@ui/studies/editCondition';
import type { ConditionDraft, PickedFace, PickPurpose } from '@ui/studies/pickedConditions';

const BASE: ConditionDraft = { support: 'fixed', load: 'force', direction: 'into', thermal: 'temperature', amount: 100, ambient: 20 };

class Study {
  doc: CadDocument = createEmptyDocument();
  readonly box: string;
  readonly id: string;
  constructor(analysisType = 'static') {
    this.box = this.run('add_box', { size: [10, 20, 30] })[0]!;
    this.id = this.run('create_analysis', { name: 's', analysisType })[0]!;
    this.run('set_part_idealization', { analysisId: this.id, entityId: this.box });
  }
  run(name: string, params: object): readonly string[] {
    const result = execute(this.doc, name, params);
    expect(result.document, result.summary).not.toBe(this.doc);
    this.doc = result.document;
    return result.affected;
  }
  get case(): AnalysisCase {
    return this.doc.analysis!.cases[this.id]!;
  }
  target(point: readonly number[] = [5, 0, 0]): object {
    return { entityId: this.box, facesNear: [point] };
  }
  face(point: PickedFace['point'], normal: PickedFace['normal'], area = 1): PickedFace {
    return { entityId: this.box, point, normal, area, region: [0] };
  }
  edit(purpose: PickPurpose, id: string, patch: Partial<ConditionDraft>, faces: PickedFace[] = []): void {
    const draft = { ...BASE, ...draftOf(this.case, purpose, id), ...patch };
    expect(editProblem(this.case, purpose, id, faces, draft)).toBeNull();
    this.run('build_project', { actions: editActions(this.case, purpose, id, faces, draft) });
  }
}

const addForce = (study: Study, vector: number[]): string =>
  study.run('add_fea_load', {
    analysisId: study.id,
    name: 'tip',
    kind: 'force',
    vector,
    loadCase: 'LC2',
    category: 'ultimate',
    target: study.target(),
  })[0]!;

describe('editing a condition in the pick bar', () => {
  it('changes only the amount of a force: same id, place, direction and load case', () => {
    const study = new Study();
    const load = addForce(study, [30, 0, 40]);
    expect(draftOf(study.case, 'load', load)).toEqual({ load: 'force', amount: 50, direction: 'keep' });
    study.edit('load', load, { amount: 100 });
    expect(study.case.loadOrder).toEqual([load]);
    expect(study.case.loads[load]).toMatchObject({ name: 'tip', loadCase: 'LC2', category: 'ultimate', target: study.target() });
    study.case.loads[load]!.vector!.forEach((c, i) => expect(c).toBeCloseTo([60, 0, 80][i]!, 9));
  });

  it('moves a force to a clicked face', () => {
    const study = new Study();
    const load = addForce(study, [0, 0, -50]);
    study.edit('load', load, {}, [study.face([0, 10, 0], [0, 1, 0])]);
    expect(study.case.loads[load]).toMatchObject({ vector: [0, 0, -50], target: study.target([0, 10, 0]) });
  });

  it('replaces a force by a pressure at the same place, in the same load case', () => {
    const study = new Study();
    const load = addForce(study, [0, 0, -50]);
    study.edit('load', load, { load: 'pressure', amount: 2 });
    const loads = Object.values(study.case.loads);
    expect(loads).toHaveLength(1);
    expect(loads[0]).toMatchObject({ kind: 'pressure', magnitude: 2, loadCase: 'LC2', category: 'ultimate', target: study.target() });
  });

  it('splits a force over two faces it now follows', () => {
    const study = new Study();
    const load = addForce(study, [0, 0, -50]);
    study.edit('load', load, { direction: 'into' }, [study.face([0, 10, 0], [0, 1, 0]), study.face([5, 0, 0], [1, 0, 0])]);
    expect(Object.values(study.case.loads).map(({ name, vector }) => [name, vector?.map((c) => c + 0)])).toEqual([
      ['tip', [0, -25, 0]],
      ['tip (2)', [-25, 0, 0]],
    ]);
  });

  it('asks for the face again when the force must follow it', () => {
    const study = new Study();
    const load = addForce(study, [0, 0, -50]);
    expect(editProblem(study.case, 'load', load, [], BASE)).toBe('Click the face the force follows.');
  });

  it('changes the kind of a support and keeps its place', () => {
    const study = new Study();
    const support = study.run('add_fea_constraint', { analysisId: study.id, name: 'wall', kind: 'fixed', target: study.target() })[0]!;
    study.edit('support', support, { support: 'symmetry' });
    expect(Object.values(study.case.constraints)).toMatchObject([{ kind: 'symmetry', target: study.target() }]);
  });

  it('reads a pinned solid face as what it is: fixed', () => {
    const study = new Study();
    const support = study.run('add_fea_constraint', { analysisId: study.id, name: 'pin', kind: 'pinned', target: study.target() })[0]!;
    expect(canPin(study.case)).toBe(false);
    expect(draftOf(study.case, 'support', support)).toEqual({ support: 'fixed' });
  });

  it('changes the values of a convection condition', () => {
    const study = new Study('heat_steady');
    const bc = study.run('add_thermal_bc', {
      analysisId: study.id,
      name: 'air',
      kind: 'film',
      filmCoefficient: { value: 10, unit: 'W/(m^2*K)' },
      sinkTemperature: { value: 20, unit: 'degC' },
      source: { citation: 'VDI Heat Atlas' },
      target: study.target(),
    })[0]!;
    study.edit('thermal', bc, { amount: 25, ambient: 30 });
    expect(study.case.thermal?.bcs[bc]).toMatchObject({
      name: 'air',
      source: { citation: 'VDI Heat Atlas' },
      bc: { filmCoefficient: { value: 25 }, sinkTemperature: { value: 30 }, target: study.target() },
    });
  });

  it('sends what the bar cannot express to the form', () => {
    const study = new Study();
    const moment = study.run('add_fea_load', {
      analysisId: study.id,
      name: 'm',
      kind: 'moment',
      vector: [0, 0, 5],
      target: study.target(),
    })[0]!;
    expect(draftOf(study.case, 'load', moment)).toBeNull();
  });
});
