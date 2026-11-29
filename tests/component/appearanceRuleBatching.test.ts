/** Viewport batching of rule-styled solids: plant buckets take the rule surface; component batches and own-path decisions honour rules. */

import { describe, expect, it } from 'vitest';
import type { AppearanceRule } from '@core/model/appearance';
import { type CadDocument, type Entity, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { bucketSurface } from '@ui/viewport/3d/plant/plantClassSurfaces';
import { needsOwnSurface } from '@ui/viewport/3d/appearance/surfacePlan';
import { planComponentBatches } from '@ui/viewport/3d/componentInstancePlan';

const rule: AppearanceRule = {
  id: 'steel',
  tag: 'member',
  appearance: { baseColor: { value: '#56708a' }, metalness: { value: 0 }, roughness: { value: 0.4 }, libraryId: 'painted' },
};

describe('rule buckets of the plant batch', () => {
  it('a rule key takes the rule colour, metalness and roughness (renderer defaults for absent channels)', () => {
    expect(bucketSurface('rule:steel', {}, new Map(), [rule])).toEqual({ metalness: 0, roughness: 0.4, color: '#56708a' });
    const bare: AppearanceRule = { id: 'bare', tag: 'x', appearance: {} };
    expect(bucketSurface('rule:bare', {}, new Map(), [bare])).toEqual({ metalness: 0, roughness: 0.5 });
    expect(bucketSurface('rule:gone', {}, new Map(), [rule])).toBeUndefined();
    expect(bucketSurface('rule:steel', {}, new Map())).toBeUndefined();
  });
});

describe('needsOwnSurface', () => {
  it('only image maps, emission and transmission need a solid of its own', () => {
    expect(needsOwnSurface(undefined)).toBe(false);
    expect(needsOwnSurface(rule.appearance)).toBe(false);
    expect(needsOwnSurface({ coat: { value: 0.3 } })).toBe(false);
    expect(needsOwnSurface({ baseColor: { texture: 'tex-1' } })).toBe(true);
    expect(needsOwnSurface({ normal: { texture: 'tex-2' } })).toBe(true);
    expect(needsOwnSurface({ emission: { value: '#ffffff' } })).toBe(true);
    expect(needsOwnSurface({ transmission: { value: 0.9 } })).toBe(true);
    expect(needsOwnSurface({ transmission: { value: 0 } })).toBe(false);
  });
});

describe('component batches with rule-styled children', () => {
  function instances(count: number): CadDocument {
    let doc = execute(createEmptyDocument(), 'add_box', { size: [1, 1, 1] }).document;
    doc = execute(doc, 'create_component', { name: 'Part', entityIds: [doc.order[0]!], componentId: 'comp-part' }).document;
    for (let i = 0; i < count; i++) doc = execute(doc, 'insert_instance', { componentId: 'comp-part', position: [i * 3, 0, 0] }).document;
    return doc;
  }

  it('a component whose child needs its own look is left to the per-entity path', () => {
    const doc = instances(10);
    const entities = Object.values(doc.entities) as Entity[];
    expect(planComponentBatches(entities, doc.components, () => true).batches).toHaveLength(1);
    expect(
      planComponentBatches(
        entities,
        doc.components,
        () => true,
        undefined,
        () => false,
      ).batches,
    ).toHaveLength(0);
  });
});
