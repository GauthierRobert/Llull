import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument, type FeatureStep } from '@core/model/types';
import { execute } from '@core/commands/registry';
import type { StepOrigin } from '@core/model/stepOrigin';
import { groupSteps, groupTitle, originTime } from '@ui/panels/history/historyGroups';
import { stepText } from '@ui/panels/history/stepText';

const withArm = (): CadDocument => {
  const made = execute(createEmptyDocument(), 'add_box', { size: [100, 20, 5] });
  return execute(made.document, 'set_entity_name', { id: made.affected[0], name: 'Arm' }).document;
};
const armId = (doc: CadDocument): string => Object.keys(doc.entities)[0] ?? '';

describe('what a history step says', () => {
  const doc = withArm();
  const target = { type: 'face', entityId: armId(doc) };
  it.each<[string, Record<string, unknown>, string]>([
    ['add_fea_load', { kind: 'force', target, vector: [0, 0, -200] }, 'Force 200 N down on Arm'],
    ['add_fea_load', { kind: 'force', target, vector: [3, 4, 0] }, 'Force 5 N on Arm'],
    ['add_fea_load', { kind: 'pressure', target, magnitude: 2 }, 'Pressure 2 MPa on Arm'],
    ['add_fea_load', { kind: 'gravity', vector: [0, 0, -9810] }, 'Own weight'],
    ['add_fea_constraint', { kind: 'fixed', target }, 'Fixed on Arm'],
    ['add_thermal_bc', { kind: 'temperature', target, value: { value: 80, unit: 'degC' } }, 'Kept at 80 °C on Arm'],
    ['assign_material', { entityIds: [armId(doc)], materialName: 'steel' }, 'Material steel on Arm'],
    ['set_material_property', { material: 'steel', property: 'E', value: 210, unit: 'GPa' }, 'steel: E 210 GPa'],
    ['set_safety_factors', { factor: 2 }, 'Required safety factor 2'],
    ['set_parameter', { name: 'width', expression: '2*h' }, 'width = 2*h'],
    ['add_cylinder', { radius: 5, height: 10 }, `Cylinder ⌀10 × 10 ${doc.units}`],
  ])('%s %j', (name, params, title) => {
    expect(stepText(doc, { name, params }).title).toBe(title);
  });

  it('keeps the name the step gave on the second line', () => {
    expect(stepText(doc, { name: 'add_box', params: { name: 'Arm', size: [100, 20, 5] } })).toEqual({
      title: `Box 100 × 20 × 5 ${doc.units}`,
      detail: 'Arm',
    });
  });

  it('any other command shows its first values; malformed params never throw', () => {
    expect(stepText(doc, { name: 'fillet_edge', params: { id: 'x', radius: 2 } }).detail).toBe('radius 2');
    for (const name of ['add_fea_load', 'add_box', 'add_thermal_bc', 'assign_material', 'set_safety_factors'])
      expect(stepText(doc, { name, params: { kind: 7, size: ['a'], factors: 1 } }).title).not.toMatch(/null|undefined|NaN/);
    expect(stepText(doc, { name: 'add_box', params: null } as unknown as FeatureStep).title).toBe('Add box');
  });
});

describe('the history as actions', () => {
  const doc = withArm();
  const plan = (at: string, title?: string): StepOrigin => ({
    source: 'cli',
    at,
    plan: 'step-2',
    ...(title === undefined ? {} : { title }),
  });
  const step = (n: number, name: string, origin?: StepOrigin): FeatureStep => ({
    id: `step-${n}`,
    name,
    params: {},
    ...(origin === undefined ? {} : { origin }),
  });

  it('one group per plan, a step of its own otherwise', () => {
    const groups = groupSteps([step(1, 'add_box'), step(2, 'add_box', plan('t')), step(3, 'boolean', plan('t')), step(4, 'add_box')]);
    expect(groups.map(({ steps }) => steps.map(({ index }) => index))).toEqual([[0], [1, 2], [3]]);
  });

  it('two plans with the same first step number (after an undo) are not one', () => {
    expect(groupSteps([step(2, 'add_box', plan('t1')), step(3, 'add_box', plan('t2'))])).toHaveLength(2);
  });

  it('names a plan by its title, else by its last telling step', () => {
    const steps = (title?: string): FeatureStep[] => [
      step(2, 'add_box', plan('t', title)),
      step(3, 'boolean', plan('t', title)),
      step(4, 'set_material_property', plan('t', title)),
    ];
    const titles = [steps('Bracket'), steps()].map((history) => groupSteps(history).map((group) => groupTitle(doc, group))[0]);
    expect(titles[0]).toBe('Bracket');
    expect(titles[1]).toMatch(/^Boolean.* and 2 more$/i);
  });

  it('gives the time alone today and the day otherwise', () => {
    const now = new Date(2026, 11, 24, 15, 0);
    const today = originTime(new Date(2026, 11, 24, 9, 5).toISOString(), now);
    expect(originTime(new Date(2026, 11, 20, 9, 5).toISOString(), now).length).toBeGreaterThan(today.length);
    expect(originTime('garbage', now)).toBe('');
  });
});
