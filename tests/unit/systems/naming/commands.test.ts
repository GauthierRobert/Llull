/** define_tag_grammar, parse_tag, retag_objects and the naming rules applied by creation (FR-S3P-43, S3P-REF-05). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getNaming } from '@aec/systems/naming/model';
import { proposeTag } from '@aec/systems/naming/rules';
import { getSupports } from '@aec/systems/supports/model';
import { namingErrors } from '@aec/systems/naming/validate';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { equipmentScene } from '../spaces/fixtures';

const DUCT_RULE = { class: 'duct', builtin: 'duct', values: { system: 'SA' } };

describe('define_tag_grammar', () => {
  it('binds a built-in grammar as the naming rule of a class', () => {
    const doc = createEmptyDocument();
    const result = ok(doc, 'define_tag_grammar', DUCT_RULE);
    expect(getNaming(result.document).rules.duct).toEqual({ grammar: 'duct', values: { system: 'SA' } });
    expect(result.data).toMatchObject({ grammar: 'duct', class: 'duct', builtin: true });
    expect(result.summary).toContain('D-SA-001');
    expect(result.affected).toEqual([]);
  });

  it('defines a project grammar and binds it', () => {
    const doc = apply(createEmptyDocument(), 'define_tag_grammar', {
      id: 'zoneTag',
      class: 'space',
      separator: '/',
      segments: [
        { kind: 'literal', text: 'Z' },
        { kind: 'enum', name: 'unit', values: ['U1', 'U2'] },
        { kind: 'number', name: 'n', width: 2 },
      ],
      values: { unit: 'U2' },
    });
    expect(getNaming(doc).grammarOrder).toEqual(['zoneTag']);
    expect(proposeTag(doc, 'space')).toEqual({ ok: true, tag: 'Z/U2/01' });
    expect(proposeTag(doc, 'space', {}, ['Z/U2/01', 'Z/U1/09'])).toEqual({ ok: true, tag: 'Z/U2/02' });
    expect(namingErrors(getNaming(doc))).toEqual([]);
  });

  it('replaces a project grammar of the same id and keeps its order', () => {
    const segments = [
      { kind: 'literal', text: 'A' },
      { kind: 'number', name: 'n' },
    ];
    let doc = apply(createEmptyDocument(), 'define_tag_grammar', { id: 'g', segments });
    doc = apply(doc, 'define_tag_grammar', { id: 'h', segments });
    doc = apply(doc, 'define_tag_grammar', { id: 'g', segments: [{ kind: 'number', name: 'n', width: 3 }] });
    expect(getNaming(doc).grammarOrder).toEqual(['g', 'h']);
    expect(getNaming(doc).grammars['g']?.segments).toHaveLength(1);
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    execute(doc, 'define_tag_grammar', DUCT_RULE);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('refuses bad input with stable codes', () => {
    const doc = createEmptyDocument();
    expectRefusal(doc, 'define_tag_grammar', { id: 'duct', segments: [{ kind: 'number', name: 'n' }] }, 'NAM_BUILTIN_LOCKED');
    expectRefusal(doc, 'define_tag_grammar', { id: 'x', segments: [{ kind: 'literal', text: 'a' }] }, 'NAM_GRAMMAR_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { segments: [{ kind: 'number', name: 'n' }] }, 'NAM_GRAMMAR_INVALID');
    expectRefusal(
      doc,
      'define_tag_grammar',
      { id: 'x', builtin: 'duct', segments: [{ kind: 'number', name: 'n' }] },
      'NAM_GRAMMAR_INVALID',
    );
    expectRefusal(doc, 'define_tag_grammar', { id: 'x' }, 'NAM_GRAMMAR_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { class: 'duct', id: 'nope' }, 'NAM_GRAMMAR_UNKNOWN');
    expectRefusal(doc, 'define_tag_grammar', { class: 'duct' }, 'NAM_GRAMMAR_UNKNOWN');
    expectRefusal(doc, 'define_tag_grammar', { class: 'duct', builtin: 'duct', values: { nope: 1 } }, 'NAM_VALUES_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { class: 'duct', builtin: 'duct', values: { system: 'XX' } }, 'NAM_VALUES_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { builtin: 'duct', values: { system: 'SA' } }, 'NAM_GRAMMAR_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { id: 'bad id', segments: [{ kind: 'number', name: 'n' }] }, 'CMD_INVALID_PARAMS');
  });
});

describe('parse_tag', () => {
  const doc = apply(createEmptyDocument(), 'define_tag_grammar', DUCT_RULE);

  it('reads a tag with a grammar or the rule of a class', () => {
    expect(data(doc, 'parse_tag', { tag: 'D-SA-012', grammar: 'duct' })).toEqual({
      ok: true,
      grammar: 'duct',
      values: { system: 'SA', sequence: 12 },
      normalised: 'D-SA-012',
    });
    expect(data(doc, 'parse_tag', { tag: 'D-SA-012', class: 'duct' })).toMatchObject({ ok: true });
  });

  it('is total: a tag that does not fit is data with the position', () => {
    const result = ok(doc, 'parse_tag', { tag: 'D-QQ-012', grammar: 'duct' });
    expect(result.rejected).toBeUndefined();
    expect(result.data).toMatchObject({ ok: false, position: 2 });
  });

  it('lists every grammar that fits when none is named', () => {
    const answer = data<{ matches: Array<{ grammar: string }> }>(doc, 'parse_tag', { tag: 'HS-0042' });
    expect(answer.matches.map((match) => match.grammar)).toEqual(['support']);
    expect(data<{ ok: boolean }>(doc, 'parse_tag', { tag: '???' }).ok).toBe(false);
  });

  it('refuses an unknown grammar or a class without a rule', () => {
    expectRefusal(doc, 'parse_tag', { tag: 'x', grammar: 'nope' }, 'NAM_GRAMMAR_UNKNOWN');
    expectRefusal(doc, 'parse_tag', { tag: 'x', class: 'tray' }, 'NAM_CLASS_UNKNOWN');
  });
});

describe('retag_objects', () => {
  const scene = equipmentScene();

  it('renames equipment by explicit tags through rename_equipment_tag', () => {
    const result = ok(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'P-901' }] });
    expect(result.data).toMatchObject({ renamed: [{ kind: 'equipment', from: 'P-201', to: 'P-901' }] });
    expect(result.affected).toHaveLength(1);
    expect(Object.values(result.document.building?.elements ?? {}).map((element) => element.mark)).toContain('P-901');
  });

  it('numbers objects with a grammar, in the order given', () => {
    const withRule = apply(scene, 'define_tag_grammar', {
      id: 'eq',
      class: 'equipment',
      segments: [
        { kind: 'literal', text: 'EQ' },
        { kind: 'number', name: 'n', width: 3 },
      ],
      separator: '-',
    });
    const result = ok(withRule, 'retag_objects', { objects: ['V-201', 'P-201'], start: 10, step: 5 });
    expect(result.data).toMatchObject({
      renamed: [
        { from: 'V-201', to: 'EQ-010' },
        { from: 'P-201', to: 'EQ-015' },
      ],
    });
  });

  it('a swap is valid, a collision refuses and lists the holders, skip renames the rest', () => {
    const swapped = ok(scene, 'retag_objects', {
      renames: [
        { object: 'P-201', tag: 'V-201' },
        { object: 'V-201', tag: 'P-201' },
      ],
    });
    expect(swapped.data).toMatchObject({ collisions: [] });
    const refused = expectRefusal(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'V-201' }] }, 'NAM_TAG_COLLISION');
    expect(refused.error?.detail).toMatchObject({ collisions: [{ kind: 'equipment', tag: 'V-201' }] });
    const skipped = ok(scene, 'retag_objects', {
      renames: [
        { object: 'P-201', tag: 'V-201' },
        { object: 'TK-201', tag: 'TK-900' },
      ],
      onCollision: 'skip',
    });
    expect(skipped.data).toMatchObject({ renamed: [{ to: 'TK-900' }], skipped: [{ object: 'P-201', reason: 'collision' }] });
  });

  it('renames spaces and reports tags off the naming rule', () => {
    let doc = apply(scene, 'define_space', { name: 'AREA-1', kind: 'area', box: { min: [0, 0, 0], max: [1000, 1000, 1000] } });
    doc = apply(doc, 'define_tag_grammar', {
      class: 'space',
      id: 'spc',
      segments: [
        { kind: 'literal', text: 'S' },
        { kind: 'number', name: 'n', width: 2 },
      ],
    });
    const result = ok(doc, 'retag_objects', { renames: [{ object: 'AREA-1', tag: 'AREA-2' }], kind: 'space' });
    expect(result.data).toMatchObject({
      renamed: [{ kind: 'space', to: 'AREA-2' }],
      warnings: ['AREA-2 does not fit the naming rule spc'],
    });
  });

  it('does nothing for an unchanged tag, and is pure', () => {
    const before = JSON.stringify(scene);
    const result = ok(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'P-201' }] });
    expect(result.document).toBe(scene);
    expect(result.affected).toEqual([]);
    expect(JSON.stringify(scene)).toBe(before);
  });

  it('refuses unknown objects, bad tags, double naming, empty requests', () => {
    expectRefusal(scene, 'retag_objects', { renames: [{ object: 'nope', tag: 'X-1' }] }, 'NAM_OBJECT_UNKNOWN');
    expectRefusal(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'a b' }] }, 'NAM_TAG_INVALID');
    expectRefusal(
      scene,
      'retag_objects',
      {
        renames: [
          { object: 'P-201', tag: 'A-1' },
          { object: 'P-201', tag: 'A-2' },
        ],
      },
      'NAM_OBJECT_UNKNOWN',
    );
    expectRefusal(scene, 'retag_objects', {}, 'NAM_NOTHING_TO_DO');
    expectRefusal(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'A-1' }], objects: ['V-201'] }, 'NAM_NOTHING_TO_DO');
    expectRefusal(scene, 'retag_objects', { objects: ['V-201'] }, 'NAM_GRAMMAR_UNKNOWN');
    expectRefusal(scene, 'retag_objects', { objects: ['V-201'], grammar: 'duct' }, 'NAM_VALUES_INVALID');
    expectRefusal(scene, 'retag_objects', { renames: [{ object: '__proto__', tag: 'A-1' }] }, 'NAM_OBJECT_UNKNOWN');
    expectRefusal(scene, 'retag_objects', { renames: [{ object: 'P-201', tag: 'A-1' }], kind: 'tray' }, 'NAM_OBJECT_UNKNOWN');
  });
});

describe('naming rules on creation', () => {
  it('attach_space takes its default name from the space rule', () => {
    let doc = apply(equipmentScene(), 'define_tag_grammar', {
      class: 'space',
      id: 'sp',
      segments: [
        { kind: 'literal', text: 'MS' },
        { kind: 'number', name: 'n', width: 3 },
      ],
    });
    doc = apply(doc, 'attach_space', { objectId: 'P-201', kind: 'maintenance', offset: [0, 0, 0], size: [3000, 3000, 3000] });
    const second = data<{ space: { name: string } }>(doc, 'attach_space', {
      objectId: 'V-201',
      kind: 'maintenance',
      offset: [0, 0, 0],
      size: [3000, 3000, 3000],
    });
    expect(second.space.name).toBe('MS002');
  });

  it('a rule without a value for a field falls back to the default and says so', () => {
    const doc = apply(equipmentScene(), 'define_tag_grammar', {
      class: 'space',
      id: 'sp2',
      segments: [
        { kind: 'enum', name: 'unit', values: ['U1'] },
        { kind: 'number', name: 'n' },
      ],
    });
    const result = ok(doc, 'attach_space', { objectId: 'P-201', kind: 'maintenance', offset: [0, 0, 0], size: [3000, 3000, 3000] });
    expect((result.data as { space: { name: string } }).space.name).toBe('P-201-maintenance');
  });

  it('exposes support marks of a document without supports as empty', () => {
    expect(getSupports(createEmptyDocument() as CadDocument).supportOrder).toEqual([]);
  });
});
