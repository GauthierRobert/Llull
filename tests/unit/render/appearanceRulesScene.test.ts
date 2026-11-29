/** Appearance rules in render_realistic's scene and the render plan: precedence on component children, sheets, rule buckets, instances. */

import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { type CadDocument, type Entity, createEmptyDocument } from '@core/model/types';
import { ruleMatches } from '@core/model/appearance';
import { collectSceneGeometry } from '@core/commands/render/realistic/sceneGeometry';
import { MaterialBank } from '@core/commands/render/realistic/sceneMaterials';
import { planScene, ruleIdOfPlanKey, rulePlanKey } from '@core/geometry/renderPlan';
import { boxInstance } from '../../helpers/boxInstance';

const run = (doc: CadDocument, name: string, params: object): CadDocument => {
  const result = execute(doc, name, params);
  expect(result.error, result.summary).toBeUndefined();
  return result.document;
};

const limits = { maxInstances: 100, maxTriangles: 10_000_000 };

/** The materials the scene placed, in instance order. */
function placedLooks(doc: CadDocument): { coat: number; roughness: number; baseColor: readonly number[] }[] {
  const bank = new MaterialBank({});
  const geometry = collectSceneGeometry(doc, bank, limits);
  return Array.from({ length: geometry.instanceCount }, (_, i) => bank.materials[geometry.instances[i * 14 + 1]!]!);
}

/** The instance fixture with its component child tagged `tags` (test-built, like a loaded file). */
function taggedChild(tags: string[]): { doc: CadDocument; instanceId: string } {
  const { doc, instanceId } = boxInstance([20, 0, 0]);
  const component = doc.components['comp-part']!;
  const childId = component.order[0]!;
  const child = { ...(component.entities[childId] as Entity), tags };
  const withTags = { ...doc, components: { ...doc.components, 'comp-part': { ...component, entities: { [childId]: child } } } };
  const sourceIds = withTags.order.filter((id) => id !== instanceId);
  return { doc: run(withTags, 'delete_entities', { ids: sourceIds }), instanceId };
}

describe('appearance rules in the render_realistic scene', () => {
  it('a component child: its own rule beats the instance look; without a rule it takes the instance look', () => {
    const { doc, instanceId } = taggedChild(['part']);
    let styled = run(doc, 'apply_appearance', { appearance: 'rubber', entityIds: [instanceId] });
    styled = run(styled, 'set_appearance_rule', { id: 'parts', tag: 'part', appearance: 'painted', color: '#ff0000' });
    expect(placedLooks(styled)).toEqual([expect.objectContaining({ baseColor: [1, 0, 0], coat: expect.any(Number) })]);
    expect(placedLooks(styled)[0]!.coat).toBeGreaterThan(0);
    const untagged = run(styled, 'set_appearance_rule', { id: 'parts', tag: 'other', appearance: 'painted', color: '#ff0000' });
    expect(placedLooks(untagged)[0]).toMatchObject({ coat: 0, roughness: 0.85 });
  });

  it('a rule never selects the instance entity itself', () => {
    const { doc, instanceId } = taggedChild([]);
    const tagged = run(doc, 'set_entity_name', { id: instanceId, tags: ['part'] });
    expect(ruleMatches({ tag: 'part' }, tagged.entities[instanceId]!)).toBe(false);
    const styled = run(tagged, 'set_appearance_rule', { id: 'parts', tag: 'part', appearance: 'painted', color: '#ff0000' });
    expect(placedLooks(styled)[0]!.baseColor).not.toEqual([1, 0, 0]);
  });

  it('styles a NURBS sheet a rule selects', () => {
    let doc = run(createEmptyDocument(), 'create_nurbs_surface', {
      degreeU: 1,
      degreeV: 1,
      poles: [
        [
          [0, 0, 0],
          [0, 10, 0],
        ],
        [
          [10, 0, 0],
          [10, 10, 0],
        ],
      ],
    });
    doc = run(doc, 'set_entity_name', { id: doc.order[0]!, tags: ['skin'] });
    doc = run(doc, 'set_appearance_rule', { id: 'skin', tag: 'skin', appearance: 'painted', color: '#00ff00' });
    expect(placedLooks(doc)[0]!.baseColor).toEqual([0, 1, 0]);
  });
});

describe('appearance rules in the render plan', () => {
  it('keys rule-styled solids by rule (a display class still wins), never an instance', () => {
    let doc = run(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
    doc = run(doc, 'add_box', { size: [1, 1, 1], position: [5, 0, 0] });
    doc = run(doc, 'set_entity_name', { id: doc.order[0]!, tags: ['member'] });
    expect(planScene(doc).materialClasses).toEqual(['unassigned']);
    doc = run(doc, 'set_appearance_rule', { id: 'steel', tag: 'member', appearance: 'galvanised' });
    expect(planScene(doc).materialClasses).toEqual([rulePlanKey('steel'), 'unassigned']);
    expect(ruleIdOfPlanKey('rule:steel')).toBe('steel');
    expect(ruleIdOfPlanKey('matclass:steel')).toBeUndefined();
    const classed = run(doc, 'assign_material_class', { classId: 'concrete', entityIds: [doc.order[0]!] });
    expect(planScene(classed).materialClasses).toEqual(['matclass:concrete', 'unassigned']);
  });
});
