/** Remaining branches of the naming grammar, define_tag_grammar, retag_objects, the relationship providers of equipment and the transform helpers. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { formatTag, nextTag, parseTag, type TagGrammar } from '@aec/systems/naming/grammar';
import { axisAligned, copyTransform, flipLocal, flipPlan, mirrorTransform, unitNormal } from '@aec/systems/copy/transform';
import { apply, data, expectRefusal, ok } from '../../../helpers/commandAssertions';
import { assemblyDoc, placementDoc } from '../../plant/equipment/s3pFixtures';
import { equipmentScene } from '../spaces/fixtures';

const seg = (grammar: Partial<TagGrammar>): TagGrammar => ({ id: 'g', segments: [{ kind: 'number', name: 'n' }], ...grammar });

describe('grammar corners', () => {
  it('format names the field for a reference that does not match, a number string that is not digits, a width overflow and bounds', () => {
    const reference = seg({ segments: [{ kind: 'reference', name: 'r', pattern: '[A-Z]+' }] });
    expect(formatTag(reference, { r: 'abc' })).toMatchObject({ ok: false, field: 'r' });
    expect(formatTag(reference, { r: 'ABC' })).toEqual({ ok: true, tag: 'ABC' });
    expect(formatTag(seg({}), { n: 'x1' })).toMatchObject({ ok: false });
    expect(formatTag(seg({ segments: [{ kind: 'number', name: 'n', width: 2 }] }), { n: 123 })).toMatchObject({ ok: false });
    expect(formatTag(seg({ segments: [{ kind: 'number', name: 'n', width: 3 }] }), { n: '7' })).toEqual({ ok: true, tag: '007' });
    expect(
      formatTag(
        seg({
          segments: [
            { kind: 'literal', text: 'x' },
            { kind: 'number', name: 'n' },
          ],
          separator: '-',
        }),
        { n: 1 },
      ),
    ).toEqual({ ok: true, tag: 'x-1' });
    expect(formatTag(seg({ segments: [{ kind: 'reference', name: 'r' }] }), { r: 'a'.repeat(300) })).toMatchObject({ ok: false });
  });

  it('parse reports the expected text of every segment kind and backtracks over alternations', () => {
    expect(parseTag(seg({ segments: [{ kind: 'enum', name: 'e', values: ['A', 'B'] }] }), 'C')).toMatchObject({
      ok: false,
      expected: 'e (A | B)',
    });
    expect(parseTag(seg({ segments: [{ kind: 'number', name: 'n', width: 3 }] }), '12')).toMatchObject({
      ok: false,
      expected: 'n (3 digits)',
    });
    expect(parseTag(seg({ segments: [{ kind: 'number', name: 'n' }] }), 'x')).toMatchObject({ ok: false, expected: 'n (digits)' });
    expect(parseTag(seg({ segments: [{ kind: 'reference', name: 'r', pattern: '[A-Z]' }] }), '1')).toMatchObject({ ok: false });
    const alternation = seg({
      separator: '',
      segments: [
        { kind: 'reference', name: 'r', pattern: 'a|ab' },
        { kind: 'literal', text: 'c' },
      ],
    });
    expect(parseTag(alternation, 'abc')).toEqual({ ok: true, values: { r: 'ab' } });
    expect(
      parseTag(
        seg({
          segments: [
            { kind: 'literal', text: 'L' },
            { kind: 'number', name: 'n' },
          ],
          separator: '/',
        }),
        'L-1',
      ),
    ).toMatchObject({ ok: false, expected: '"/"' });
    expect(parseTag(seg({ segments: [{ kind: 'number', name: 'n', min: 5 }] }), '3')).toMatchObject({ ok: false });
  });

  it('next number respects min, the fixed counter value and tags of other shape', () => {
    const grammar = seg({
      segments: [
        { kind: 'enum', name: 'e', values: ['A'] },
        { kind: 'number', name: 'n', min: 10, width: 3 },
      ],
      separator: '-',
    });
    expect(nextTag(grammar, { e: 'A' }, [])).toMatchObject({ tag: 'A-010' });
    expect(nextTag(grammar, { e: 'A', n: 99 }, ['A-012'])).toMatchObject({ tag: 'A-013' });
    expect(nextTag(grammar, { e: 'Z' }, [])).toMatchObject({ problem: expect.any(String) });
  });
});

describe('define_tag_grammar corners', () => {
  const doc = createEmptyDocument();
  const segs = [
    { kind: 'enum', name: 'e', values: ['X', 'Y'] },
    { kind: 'number', name: 'n', min: 3 },
    { kind: 'reference', name: 'r' },
  ];

  it('shows an example for every segment kind and binds a project grammar by id', () => {
    const defined = ok(doc, 'define_tag_grammar', { id: 'mix', class: 'room', segments: segs, separator: '-' });
    expect(defined.summary).toContain('X-3-AAA');
    const again = ok(defined.document, 'define_tag_grammar', { id: 'mix', class: 'duct', values: { e: 'Y', r: 'ZZ' } });
    expect(again.data).toMatchObject({ grammar: 'mix', class: 'duct', builtin: false });
    expectRefusal(defined.document, 'define_tag_grammar', { id: 'mix', values: { e: 'Y' } }, 'NAM_GRAMMAR_INVALID');
    expectRefusal(doc, 'define_tag_grammar', { id: 'k', class: 'room', segments: segs, values: { n: 1, e: 'Q' } }, 'NAM_VALUES_INVALID');
    expectRefusal(
      doc,
      'define_tag_grammar',
      { class: 'room', builtin: 'room', values: Object.fromEntries(Array.from({ length: 30 }, (_, k) => [`f${k}`, k])) },
      'NAM_VALUES_INVALID',
    );
  });
});

describe('retag_objects corners', () => {
  it('an id shared by two kinds is ambiguous until kind is given; numbering takes the rule values; a rule without a number segment is refused', () => {
    let doc = apply(equipmentScene(), 'define_tag_grammar', {
      class: 'equipment',
      id: 'eqr',
      segments: [
        { kind: 'enum', name: 'e', values: ['PX'] },
        { kind: 'number', name: 'n', width: 2 },
      ],
      separator: '-',
      values: { e: 'PX' },
    });
    const numbered = ok(doc, 'retag_objects', { objects: ['P-201', 'V-201'], start: 5 });
    expect(numbered.data).toMatchObject({ renamed: [{ to: 'PX-05' }, { to: 'PX-06' }] });
    expectRefusal(doc, 'retag_objects', { objects: ['P-201'], grammar: 'eqr', values: { e: 'ZZ' } }, 'NAM_VALUES_INVALID');
    doc = apply(doc, 'define_tag_grammar', {
      id: 'fixed',
      segments: [
        { kind: 'literal', text: 'x' },
        { kind: 'enum', name: 'e', values: ['a'] },
      ],
    });
    expectRefusal(doc, 'retag_objects', { objects: ['P-201'], grammar: 'fixed', values: { e: 'a' } }, 'NAM_GRAMMAR_UNKNOWN');
    expectRefusal(doc, 'retag_objects', { objects: ['P-201'], grammar: 'nope' }, 'NAM_GRAMMAR_UNKNOWN');
    const skipped = ok(doc, 'retag_objects', {
      renames: [
        { object: 'P-201', tag: 'V-201' },
        { object: 'V-201', tag: 'V-201' },
        { object: 'TK-201', tag: 'SK-201' },
      ],
      onCollision: 'skip',
    });
    expect((skipped.data as { skipped: unknown[] }).skipped).toHaveLength(2);
  });
});

describe('relationships of equipment', () => {
  it('a skid carries its equipment, a service port belongs to its equipment, a constraint on a service port refers to it', () => {
    const doc = assemblyDoc();
    const skid = data<{ children: Array<{ relation: string }>; parents: Array<{ relation: string }> }>(doc, 'object_relationships', {
      objectId: 'SK-1',
      direction: 'parents',
    });
    expect(skid.parents.map((item) => item.relation)).toEqual(['carries', 'carries']);
    const shape = data<{ children: Array<{ kind: string; relation: string }> }>(doc, 'object_relationships', {
      objectId: 'V-9',
      direction: 'children',
    });
    expect(shape.children.map((item) => item.relation).sort()).toContain('servicePortOf');
    const placed = apply(placementDoc(), 'add_equipment_port', {
      equipment: 'A-1',
      mark: 'SA1',
      discipline: 'hvac',
      location: { position: [500, 0, 400], direction: [1, 0, 0] },
      shape: 'round',
      diameterMm: 200,
    });
    const constrained = apply(placed, 'place_equipment_relative', { equipment: 'B-1', reference: { port: 'A-1:SA1' }, alongPortMm: 1000 });
    const parents = data<{ parents: Array<{ kind: string; relation: string }> }>(constrained, 'object_relationships', {
      objectId: 'B-1',
      direction: 'parents',
    }).parents;
    expect(parents).toEqual([expect.objectContaining({ kind: 'servicePort', relation: 'placedRelativeTo' })]);
  });
});

describe('transform helpers', () => {
  it('mirror frames in the preferred axis, normalised angles, unit normals and axis alignment', () => {
    const mirror = mirrorTransform([0, 0, 0], [1, 0, 0]);
    expect(mirror.frame([1, 2], 0.3, 'y')?.flip).toBe('y');
    expect(mirror.frame([1, 2], 3.5)?.angle).toBeLessThanOrEqual(Math.PI);
    expect(mirrorTransform([0, 0, 0], [0, 0, 1]).frame([0, 0], 0)).toBeNull();
    expect(mirror.angle(0)).toBeCloseTo(Math.PI, 9);
    expect(copyTransform([0, 0, 0], 0.5, [0, 0, 0]).angle(1)).toBeCloseTo(1.5, 9);
    expect(unitNormal([0, 0, 0])).toBeNull();
    expect(unitNormal([Number.NaN, 0, 1])).toBeNull();
    expect(unitNormal([0, 3, 4])).toEqual([0, 0.6, 0.8]);
    expect(axisAligned(copyTransform([0, 0, 0], Math.PI / 2, [0, 0, 0]))).toEqual({ swap: true });
    expect(axisAligned(copyTransform([0, 0, 0], 0.4, [0, 0, 0]))).toBeNull();
    expect(flipLocal([1, 2, 3], 'x')).toEqual([-1, 2, 3]);
    expect(flipLocal([1, 2, 3], 'y')).toEqual([1, -2, 3]);
    expect(flipLocal([1, 2, 3], null)).toEqual([1, 2, 3]);
    expect(flipPlan([1, 2], 'y')).toEqual([1, -2]);
    expect(flipPlan([1, 2], 'x')).toEqual([-1, 2]);
    expect(flipPlan([1, 2], null)).toEqual([1, 2]);
    expect(
      execute(createEmptyDocument(), 'mirror_objects', { objectIds: ['x'], plane: { point: [0, 0, 0], normal: [1, 0, 0] } }).error?.code,
    ).toBe('CPY_OBJECT_UNKNOWN');
  });
});
