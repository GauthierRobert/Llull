/** Drawings of every discipline in a volume and by query (FR-S3P-36, FR-S3P-39): pipes, steel, HVAC ducts, cable trays and supports with the delivered styles. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { SLICE_SEEDS } from '../../../helpers/pluginSliceSeeds';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { create, drawingOf, scene } from './fixtures';

const BIG = { min: [-100000, -100000, -1000], max: [100000, 100000, 100000] };

function plantDoc(): CadDocument {
  const built = (SLICE_SEEDS['supports'] as { build: () => CadDocument }).build();
  return apply(built, 'define_space', { name: 'ALL', kind: 'drawing_volume', box: BIG });
}

const kindsDrawn = (doc: CadDocument, drawingId: string): string[] => Object.keys(drawingOf(doc, drawingId).objects);

describe('delivered view styles over a multi-discipline model', () => {
  const doc = plantDoc();
  const styles: Array<[string, string]> = [
    ['piping_plan', 'run-'],
    ['hvac_plan', 'duct'],
    ['cable_tray_plan', 'crun'],
    ['structural_framing_plan', 'member'],
  ];

  it.each(styles)('%s draws the objects of its discipline and labels them', (style, prefix) => {
    const made = create(doc, { volume: 'ALL', viewStyle: style, paper: 'A0' });
    const drawn = kindsDrawn(made.doc, made.rows[0]?.id as string);
    expect(drawn.length, `${style}: ${drawn.join(', ')}`).toBeGreaterThan(0);
    expect(
      drawn.some((id) => id.includes(prefix)),
      `${style}: ${drawn.join(', ')}`,
    ).toBe(true);
    expect(made.rows[0]?.labels.length).toBeGreaterThan(0);
  });

  it('support side and end styles draw elevations from south and east with supports and the pipes they carry', () => {
    const side = create(doc, { volume: 'ALL', viewStyle: 'support_side', paper: 'A0' });
    const end = create(side.doc, { volume: 'ALL', viewStyle: 'support_end', paper: 'A0' });
    expect(side.rows[0]?.name).toBe('ALL elevation south');
    expect(end.rows[0]?.name).toBe('ALL elevation east');
    expect(side.rows[0]?.objects).toBeGreaterThan(1);
    const labels = data<{ labels: Array<{ kind: string; view: string }> }>(end.doc, 'export_volume_drawing', {
      drawingId: 'ALL elevation east',
    }).labels;
    expect(new Set(labels.map((label) => label.view))).toEqual(new Set(['elevation east']));
  });

  it('one multi-discipline sheet: piping, steel and supports drawn together with a custom style', () => {
    const styled = apply(doc, 'define_view_style', {
      id: 'all',
      rules: [
        { filter: { kinds: ['pipe_run'] }, graphic: { doubleLineFromDn: 100 }, label: '{lineNumber}', dimension: { elevations: true } },
        { filter: { kinds: ['member', 'beam', 'column'] }, graphic: { outline: true, colour: 'grey' } },
        { filter: { kinds: ['support', 'duct_run', 'tray_run'] }, graphic: { outline: true, hidden: true } },
      ],
    });
    const made = create(styled, { volume: 'ALL', viewStyle: 'all', views: ['plan', 'elevation'], paper: 'A0' });
    const dxf = data<{ files: Array<{ content: string }> }>(made.doc, 'export_volume_drawing', {
      drawingId: made.rows[0]?.id,
      formats: ['dxf'],
    }).files[0]?.content as string;
    for (const layer of ['DRW-PIPE_RUN', 'DRW-MEMBER', 'DRW-DUCT_RUN-HIDDEN', 'DRW-TRAY_RUN-HIDDEN']) expect(dxf, layer).toContain(layer);
    expect(made.rows[0]?.labels).toEqual(expect.arrayContaining(['100-P-1001-CS150']));
  });
});

describe('create_drawings_by_query', () => {
  it('makes one drawing per pump, sourced on the object, with a window around it', () => {
    const doc = apply(scene(), 'define_view_style', {
      id: 'pump',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true }, label: ['{tag}'], dimension: { to: 'grid' } }],
    });
    const result = execute(doc, 'create_drawings_by_query', {
      query: { kind: 'equipment', properties: { name: 'Feed pump' } },
      viewStyle: 'pump',
      margin: 500,
    });
    const rows = (result.data as { drawings: Array<{ id: string; name: string; labels: string[]; source: string }> }).drawings;
    expect(rows).toMatchObject([{ name: 'P-101 plan', source: 'P-101', labels: ['P-101'] }]);
    const all = execute(doc, 'create_drawings_by_query', { query: { kind: 'equipment' }, viewStyle: 'pump', margin: 1500, paper: 'A3' });
    const every = (all.data as { drawings: Array<{ id: string; name: string; labels: string[] }> }).drawings;
    expect(every.map((row) => row.name)).toEqual(['P-101 plan', 'P-102 plan', 'V-101 plan']);
    expect(every[0]?.labels).toEqual(['P-101', 'P-102']);
    const record = drawingOf(all.document, every[0]?.id as string);
    expect(record).toMatchObject({
      margin: 1500,
      paper: 'A3',
      source: { kind: 'query', objectKind: 'equipment', objectId: 'equipment-1', objectTag: 'P-101' },
    });
    expect(all.affected).toEqual(every.map((row) => row.id));
  });

  it('goes out of date when the object moves and to source missing when it is deleted', () => {
    const doc = apply(scene(), 'define_view_style', {
      id: 'pump',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: {}, label: '{tag}' }],
    });
    const made = apply(doc, 'create_drawings_by_query', { query: { kind: 'equipment', properties: { tag: 'P-102' } }, viewStyle: 'pump' });
    const id = made.systems?.drawings?.drawingOrder[0] as string;
    const moved = apply(made, 'move_building_element', { elementIds: ['equipment-2'], delta: [100, 0] });
    expect(data<{ outOfDate: Array<{ id: string }> }>(moved, 'refresh_drawings', {}).outOfDate).toMatchObject([{ id }]);
    const gone = apply(made, 'delete_building_element', { elementIds: ['equipment-2'] });
    expect(data<{ sourceMissing: Array<{ id: string }> }>(gone, 'refresh_drawings', {}).sourceMissing).toMatchObject([{ id }]);
  });

  it('refuses an empty query, an unknown style, a bad view and a non-mm document', () => {
    const doc = apply(scene(), 'define_view_style', { id: 'pump', rules: [{ filter: { kinds: ['equipment'] }, graphic: {} }] });
    expectRefusal(doc, 'create_drawings_by_query', { query: { kind: 'pipe_run' }, viewStyle: 'pump' }, 'DRW_QUERY_EMPTY', 'query');
    expectRefusal(
      doc,
      'create_drawings_by_query',
      { query: { kind: 'equipment', properties: { tag: 'X' } }, viewStyle: 'pump' },
      'DRW_QUERY_EMPTY',
    );
    expectRefusal(doc, 'create_drawings_by_query', { query: { kind: 'equipment' }, viewStyle: 'nope' }, 'DRW_STYLE_UNKNOWN');
    expectRefusal(
      doc,
      'create_drawings_by_query',
      { query: { kind: 'equipment' }, viewStyle: 'pump', views: ['detail'] },
      'DRW_VIEW_INVALID',
    );
    expectRefusal(
      { ...doc, units: 'in' },
      'create_drawings_by_query',
      { query: { kind: 'equipment' }, viewStyle: 'pump' },
      'DRW_UNITS_UNSUPPORTED',
    );
    const made = apply(doc, 'create_drawings_by_query', { query: { kind: 'equipment' }, viewStyle: 'pump' });
    expectRefusal(made, 'create_drawings_by_query', { query: { kind: 'equipment' }, viewStyle: 'pump' }, 'DRW_DRAWING_EXISTS');
  });
});
