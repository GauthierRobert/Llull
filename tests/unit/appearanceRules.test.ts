/** Appearance rules (set_appearance_rule / remove_appearance_rule): document-level looks that reach plugin-derived geometry (RV1 V6 appearance-coverage). */

import { describe, expect, it } from 'vitest';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { execute } from '@core/commands/registry';
import { type AppearanceRule, resolveAppearance, ruleAppearance, ruleMatches } from '@core/model/appearance';
import { type CadDocument, type Entity, createEmptyDocument } from '@core/model/types';
import { expectNoOp, expectPure } from '../helpers/expectNoOp';

const run = (doc: CadDocument, name: string, params: object): CadDocument => {
  const result = execute(doc, name, params);
  if (result.document === doc) throw new Error(`${name} changed nothing: ${result.summary}`);
  return result.document;
};

/** Two named boxes, one tagged "tank". */
function boxes(): { doc: CadDocument; tankId: string; pumpId: string } {
  let doc = run(createEmptyDocument(), 'add_box', { size: [1, 1, 1] });
  const tankId = doc.order[0] as string;
  doc = run(doc, 'add_box', { size: [1, 1, 1], position: [5, 0, 0] });
  const pumpId = doc.order[1] as string;
  doc = run(doc, 'set_entity_name', { id: tankId, name: 'Syrup Tank T-1', tags: ['tank'] });
  doc = run(doc, 'set_entity_name', { id: pumpId, name: 'Syrup pump P-1' });
  return { doc, tankId, pumpId };
}

/** One building steel member: its body entity is plugin-derived (guarded). */
function member(): { doc: CadDocument; bodyId: string } {
  let doc = run(createEmptyDocument(), 'add_level', { name: 'L0', elevation: 0 });
  doc = run(doc, 'add_steel_member', { profile: 'IPE200', start: [0, 0, 3000], end: [4000, 0, 3000] });
  const bodyId = doc.order.find((id) => doc.entities[id]?.tags?.includes('member') === true);
  if (bodyId === undefined) throw new Error('no member body');
  return { doc, bodyId };
}

const rulesOf = (doc: CadDocument): readonly AppearanceRule[] => doc.appearance?.rules ?? [];

describe('set_appearance_rule', () => {
  it('adds a rule by tag, counts its reach, edits no entity and is pure', () => {
    const { doc } = boxes();
    const result = execute(doc, 'set_appearance_rule', { id: 'tanks', tag: 'tank', appearance: 'painted', color: '#336699' });
    expect(result.affected).toEqual([]);
    expect(result.document.entities).toBe(doc.entities);
    expect(result.summary).toContain("set_appearance_rule 'tanks' (added, 1 of 1): tag 'tank' -> 'painted'");
    expect(result.summary).toContain('matches 1 top-level entity');
    expect(rulesOf(result.document)).toEqual([
      { id: 'tanks', tag: 'tank', appearance: expect.objectContaining({ libraryId: 'painted', baseColor: { value: '#336699' } }) },
    ]);
    expectPure(doc, () => execute(doc, 'set_appearance_rule', { id: 'tanks', tag: 'tank', appearance: 'painted' }));
  });

  it('matches a name substring case-insensitively, ANDs tag and name, and replaces a rule in place by id', () => {
    const { doc } = boxes();
    let next = run(doc, 'set_appearance_rule', { id: 'syrup', nameContains: 'SYRUP', appearance: 'stainless' });
    next = run(next, 'set_appearance_rule', { id: 'tank-syrup', tag: 'tank', nameContains: 'pump', appearance: 'glass' });
    const replaced = execute(next, 'set_appearance_rule', { id: 'syrup', nameContains: 'syrup', appearance: 'galvanised' });
    expect(replaced.summary).toContain('(replaced, 1 of 2)');
    expect(replaced.summary).toContain('matches 2 top-level entities');
    expect(rulesOf(replaced.document).map((rule) => [rule.id, rule.appearance.libraryId])).toEqual([
      ['syrup', 'galvanised'],
      ['tank-syrup', 'glass'],
    ]);
    const andRule = execute(next, 'set_appearance_rule', { id: 'none', tag: 'tank', nameContains: 'pump', appearance: 'glass' });
    expect(andRule.summary).toContain('matches 0 top-level entities');
  });

  it('says how many matched entities keep their own override', () => {
    const { doc, tankId } = boxes();
    const overridden = run(doc, 'apply_appearance', { appearance: 'rubber', entityIds: [tankId] });
    const result = execute(overridden, 'set_appearance_rule', { id: 'tanks', tag: 'tank', appearance: 'painted' });
    expect(result.summary).toContain('matches 1 top-level entity, 1 of them keep their own override');
  });

  it('reaches building-generated geometry that apply_appearance is refused on', () => {
    const { doc, bodyId } = member();
    expect(execute(doc, 'apply_appearance', { appearance: 'painted', entityIds: [bodyId] }).summary).toContain('rejected');
    const result = execute(doc, 'set_appearance_rule', { id: 'steel', tag: 'member', appearance: 'painted', color: '#c9a227' });
    expect(result.summary).toContain('matches 1 top-level entity');
    const body = result.document.entities[bodyId] as Entity;
    expect(resolveAppearance(body, undefined, rulesOf(result.document))?.baseColor?.value).toBe('#c9a227');
  });

  it.each([
    [{ id: 'r', tag: 'tank', appearance: 'unobtainium' }, 'APPEARANCE_NOT_FOUND'],
    [{ id: 'r', tag: 'tank', appearance: 'painted', color: 'blue' }, 'APPEARANCE_PARAM_INVALID'],
    [{ id: 'bad id!', tag: 'tank', appearance: 'painted' }, 'APPEARANCE_RULE_INVALID'],
    [{ id: 'r', appearance: 'painted' }, 'APPEARANCE_RULE_INVALID'],
    [{ id: 'r', tag: '', nameContains: '', appearance: 'painted' }, 'APPEARANCE_RULE_INVALID'],
  ])('refuses %j with %s', (params, code) => {
    const { doc } = boxes();
    const result = execute(doc, 'set_appearance_rule', params);
    expectNoOp(result, doc, code);
    expect(result.error?.code).toBe(code);
  });
});

describe('remove_appearance_rule', () => {
  it('removes one rule, keeps the order of the rest, and drops the list with the last one', () => {
    let doc = boxes().doc;
    doc = run(doc, 'set_appearance_rule', { id: 'a', tag: 'tank', appearance: 'painted' });
    doc = run(doc, 'set_appearance_rule', { id: 'b', nameContains: 'pump', appearance: 'steel' });
    doc = run(doc, 'set_appearance_rule', { id: 'c', nameContains: 'syrup', appearance: 'glass' });
    const result = execute(doc, 'remove_appearance_rule', { id: 'b' });
    expect(result.summary).toBe("remove_appearance_rule 'b': 2 rules left.");
    expect(rulesOf(result.document).map((rule) => rule.id)).toEqual(['a', 'c']);
    expectPure(doc, () => execute(doc, 'remove_appearance_rule', { id: 'b' }));
    let last = run(result.document, 'remove_appearance_rule', { id: 'a' });
    last = run(last, 'remove_appearance_rule', { id: 'c' });
    expect(last.appearance).toEqual({ textures: {}, textureOrder: [] });
  });

  it('refuses an unknown id with APPEARANCE_RULE_NOT_FOUND', () => {
    const doc = run(boxes().doc, 'set_appearance_rule', { id: 'a', tag: 'tank', appearance: 'painted' });
    const result = execute(doc, 'remove_appearance_rule', { id: 'zz' });
    expectNoOp(result, doc, "no appearance rule 'zz' (rules: a)");
    expect(result.error?.code).toBe('APPEARANCE_RULE_NOT_FOUND');
    const empty = createEmptyDocument();
    expectNoOp(execute(empty, 'remove_appearance_rule', { id: 'zz' }), empty, "no appearance rule 'zz'");
  });
});

describe('rule resolution', () => {
  const painted: AppearanceRule = { id: 'p', tag: 'tank', appearance: { baseColor: { value: '#ff0000' }, libraryId: 'painted' } };
  const steel: AppearanceRule = { id: 's', nameContains: 'tank', appearance: { metalness: { value: 1 }, libraryId: 'steel' } };

  it('entity override beats a rule, a rule beats the material, and the first matching rule wins', () => {
    const entity = { tags: ['tank'], name: 'Tank' };
    const material = { appearance: { roughness: { value: 0.9 } } };
    expect(resolveAppearance(entity, material, [painted, steel])).toEqual({ roughness: { value: 0.9 }, ...painted.appearance });
    expect(resolveAppearance({ ...entity, appearance: { libraryId: 'own' } }, undefined, [painted])).toEqual({ libraryId: 'own' });
    expect(ruleAppearance([steel, painted], entity)).toBe(steel.appearance);
    expect(resolveAppearance({ tags: ['pump'] }, material, [painted])).toBe(material.appearance);
    expect(ruleAppearance(undefined, entity)).toBeUndefined();
  });

  it('a rule without criteria matches nothing; criteria are ANDed', () => {
    expect(ruleMatches({}, { tags: ['tank'], name: 'Tank' })).toBe(false);
    expect(ruleMatches({ tag: 'tank', nameContains: 'pump' }, { tags: ['tank'], name: 'Tank' })).toBe(false);
    expect(ruleMatches({ nameContains: 'ank' }, {})).toBe(false);
  });
});

describe('rules in list_appearances, remove_texture and saved files', () => {
  it('list_appearances lists the rules in order with their reach', () => {
    let doc = boxes().doc;
    doc = run(doc, 'set_appearance_rule', { id: 'tanks', tag: 'tank', appearance: 'painted' });
    const result = execute(doc, 'list_appearances', {});
    expect(result.summary).toContain('1 rules;');
    expect((result.data as { rules: unknown[] }).rules).toEqual([
      expect.objectContaining({ id: 'tanks', tag: 'tank', nameContains: null, libraryId: 'painted', matched: 1, overridden: 0 }),
    ]);
  });

  it('remove_texture names a rule that still uses the texture', () => {
    const texture = {
      id: 'tex-1',
      name: 'albedo',
      key: 'a'.repeat(64),
      format: 'png',
      colorSpace: 'srgb',
      width: 8,
      height: 8,
      bytes: 100,
    } as const;
    const doc: CadDocument = {
      ...createEmptyDocument(),
      appearance: {
        textures: { 'tex-1': texture },
        textureOrder: ['tex-1'],
        rules: [{ id: 'r', tag: 'tank', appearance: { baseColor: { texture: 'tex-1' } } }],
      },
    };
    expectNoOp(execute(doc, 'remove_texture', { texture: 'tex-1' }), doc, "appearance rule 'r'");
  });

  it('rules survive save / load; a bad saved rule is refused on load', () => {
    const doc = run(member().doc, 'set_appearance_rule', { id: 'steel', tag: 'member', appearance: 'galvanised' });
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.appearance?.rules).toEqual(doc.appearance?.rules);
    const bodyId = loaded.order.find((id) => loaded.entities[id]?.tags?.includes('member') === true) as string;
    expect(resolveAppearance(loaded.entities[bodyId] as Entity, undefined, loaded.appearance?.rules)?.libraryId).toBe('galvanised');
    const rule = { id: 'x', tag: 'member', appearance: { libraryId: 'steel' } };
    const withRules = (rules: unknown): string => {
      const saved = JSON.parse(serializeDocument(doc)) as { document: Record<string, unknown> };
      saved.document['appearance'] = { textures: {}, textureOrder: [], rules };
      return JSON.stringify(saved);
    };
    expect(() => deserializeDocument(withRules({}))).toThrow(/appearance.rules must be an array/);
    expect(() => deserializeDocument(withRules([rule, rule]))).toThrow(/duplicate rule id 'x'/);
    expect(() => deserializeDocument(withRules([{ id: 'x', appearance: {} }]))).toThrow(/needs a tag or a nameContains/);
    expect(() => deserializeDocument(withRules([{ id: 'x', tag: 3, appearance: {} }]))).toThrow(/must be non-empty strings/);
    expect(() => deserializeDocument(withRules([{ id: 'x', tag: '', appearance: {} }]))).toThrow(/must be non-empty strings/);
    expect(() => deserializeDocument(withRules([{ id: 'bad id', tag: 'a', appearance: {} }]))).toThrow(/must be 1-64 of/);
    expect(() => deserializeDocument(withRules([{ tag: 'a', appearance: {} }]))).toThrow(/must be \{ id, tag\?/);
    expect(() => deserializeDocument(withRules([{ id: 'x', tag: 'a', appearance: { baseColor: { value: 'red' } } }]))).toThrow(/#rrggbb/);
    expect(() => deserializeDocument(withRules([{ id: 'x', tag: 'a', appearance: { baseColor: { texture: 'nope' } } }]))).toThrow(
      /appearance.rules\[0\].appearance references unknown texture 'nope'/,
    );
  });
});
