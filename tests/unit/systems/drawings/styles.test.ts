/** `define_label_rule`, `define_view_style`, `list_view_styles` (FR-S3P-35, FR-S3P-39): templates, rules, delivered styles, refusals. */
import { describe, expect, it } from 'vitest';
import { renderTemplate, templateFields, templateProblem } from '@aec/systems/drawings/fields';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { execute } from '@core/commands/registry';
import { scene } from './fixtures';

const RULE = { filter: { kinds: ['equipment'] }, graphic: { outline: true }, label: '{tag}' };

describe('define_label_rule', () => {
  it('stores a template, lists its fields and replaces it on the same id', () => {
    const doc = apply(scene(), 'define_label_rule', { id: 'line', template: '{lineNumber}' });
    expect(doc.systems?.drawings?.labelRules['line']).toEqual({ id: 'line', template: '{lineNumber}' });
    expect(doc.systems?.drawings?.labelRuleOrder).toEqual(['line']);
    const again = execute(doc, 'define_label_rule', { id: 'line', template: 'EL {cl}' });
    expect(again.affected).toEqual(['line']);
    expect(again.data).toMatchObject({ replaced: true, rule: { template: 'EL {cl}', fields: ['cl'] } });
    expect(again.document.systems?.drawings?.labelRuleOrder).toEqual(['line']);
  });

  it('refuses an unknown field with DRW_LABEL_UNKNOWN_FIELD and a syntax error with DRW_LABEL_SYNTAX', () => {
    const doc = scene();
    const unknown = expectRefusal(
      doc,
      'define_label_rule',
      { id: 'bad', template: '{noSuchField}' },
      'DRW_LABEL_UNKNOWN_FIELD',
      'template',
    );
    expect(unknown.summary).toContain('noSuchField');
    expectRefusal(doc, 'define_label_rule', { id: 'bad', template: '{tag' }, 'DRW_LABEL_SYNTAX');
    expectRefusal(doc, 'define_label_rule', { id: 'bad', template: '{{tag}}' }, 'DRW_LABEL_SYNTAX');
  });

  it('rejects an id with a brace or a space as invalid params (no document change)', () => {
    const doc = scene();
    const result = execute(doc, 'define_label_rule', { id: 'a b', template: '{tag}' });
    expect(result.document).toBe(doc);
    expect(result.rejected).toBe(true);
  });

  it('renders a template over properties; a missing or empty field prints nothing', () => {
    expect(renderTemplate('EL {cl} / {tag}', { cl: '+2500', tag: 'P-101' })).toBe('EL +2500 / P-101');
    expect(renderTemplate('{lineNumber}', { tag: 'P-101' })).toBeNull();
    expect(renderTemplate('{tag}', { tag: '' })).toBeNull();
    expect(renderTemplate('{toString}', { tag: 'x' })).toBeNull();
    expect(templateFields('{a}-{b}x')).toEqual(['a', 'b']);
    expect(templateProblem('')?.code).toBe('DRW_LABEL_SYNTAX');
    expect(templateProblem('x'.repeat(121))?.code).toBe('DRW_LABEL_SYNTAX');
    expect(templateProblem('plain text')).toBeNull();
  });
});

describe('define_view_style', () => {
  it('stores rules with label ids and inline templates normalised to lists', () => {
    let doc = apply(scene(), 'define_label_rule', { id: 'tag', template: '{tag}' });
    const result = execute(doc, 'define_view_style', {
      id: 'mine',
      rules: [
        { ...RULE, label: ['tag', 'W {weight}'], dimension: { to: 'equipment_centres' } },
        { filter: { kinds: ['member'], properties: { tag: 'B1' } }, label: 'tag' },
      ],
      defaultViews: ['elevation'],
    });
    expect(result.affected).toEqual(['mine']);
    doc = result.document;
    const style = doc.systems?.drawings?.viewStyles['mine'];
    expect(style?.rules[0]?.label).toEqual(['tag', 'W {weight}']);
    expect(style?.rules[1]).toMatchObject({ graphic: {}, label: ['tag'], filter: { properties: { tag: 'B1' } } });
    expect(style?.defaultViews).toEqual([{ view: 'elevation' }]);
    expect(doc.systems?.drawings?.styleOrder).toEqual(['mine']);
  });

  it('refuses an unknown label rule, a bad inline template, single with outline and a detail without window', () => {
    const doc = scene();
    expectRefusal(doc, 'define_view_style', { id: 's', rules: [{ ...RULE, label: 'nope' }] }, 'DRW_LABEL_RULE_UNKNOWN');
    expectRefusal(doc, 'define_view_style', { id: 's', rules: [{ ...RULE, label: '{nope}' }] }, 'DRW_LABEL_UNKNOWN_FIELD');
    expectRefusal(doc, 'define_view_style', { id: 's', rules: [{ ...RULE, label: '{tag' }] }, 'DRW_LABEL_SYNTAX');
    expectRefusal(
      doc,
      'define_view_style',
      { id: 's', rules: [{ ...RULE, graphic: { single: true, outline: true } }] },
      'DRW_STYLE_INVALID',
    );
    expectRefusal(doc, 'define_view_style', { id: 's', rules: [RULE], defaultViews: ['detail'] }, 'DRW_VIEW_INVALID', 'defaultViews');
  });

  it('a style with a delivered id replaces the delivered one in this document', () => {
    const doc = apply(scene(), 'define_view_style', { id: 'piping_plan', rules: [RULE] });
    const listed = data<{ delivered: Array<{ id: string }>; defined: Array<{ id: string }> }>(doc, 'list_view_styles', {});
    expect(listed.delivered.map((style) => style.id)).toContain('piping_plan');
    expect(listed.defined.map((style) => style.id)).toEqual(['piping_plan']);
  });
});

describe('list_view_styles', () => {
  it('lists the seven delivered styles of FR-S3P-39, fields and kinds', () => {
    const listed = data<{
      delivered: Array<{ id: string; defaultViews: Array<{ view: string; direction?: string }> }>;
      labelFields: string[];
      objectKinds: string[];
    }>(scene(), 'list_view_styles', {});
    expect(listed.delivered.map((style) => style.id)).toEqual([
      'piping_plan',
      'equipment_plan',
      'structural_framing_plan',
      'hvac_plan',
      'cable_tray_plan',
      'support_side',
      'support_end',
    ]);
    expect(listed.delivered.find((style) => style.id === 'support_side')?.defaultViews).toEqual([
      { view: 'elevation', direction: 'south' },
    ]);
    expect(listed.delivered.find((style) => style.id === 'support_end')?.defaultViews).toEqual([{ view: 'elevation', direction: 'east' }]);
    expect(listed.labelFields).toContain('lineNumber');
    expect(listed.objectKinds).toContain('pipe_run');
  });
});
