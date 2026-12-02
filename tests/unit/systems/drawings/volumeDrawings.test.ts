/** `create_volume_drawings`, `export_volume_drawing`, `add_key_plan`, `set_drawing_template` (FR-S3P-36, FR-S3P-38, S3P-DRW-11). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { create, drawingOf, scene, styled } from './fixtures';

interface Exported {
  drawing: { id: string; name: string; revision: number };
  paper: string;
  scale: number;
  upToDate: boolean;
  matchesRecord: boolean;
  files: Array<{ name: string; format: string; content: string; sha256: string }>;
  labels: Array<{ kind: string; text: string; objectId: string; view: string }>;
  fits: boolean;
}

const exported = (doc: Parameters<typeof data>[0], drawingId: string, formats: string[] = ['svg']): Exported =>
  data<Exported>(doc, 'export_volume_drawing', { drawingId, formats });

describe('create_volume_drawings', () => {
  it('makes one drawing per volume with name, record, hashes and the labels of the style', () => {
    const { doc, rows } = create(styled(), { volume: ['AREA-A', 'AREA-B'], viewStyle: 'equip' });
    expect(rows.map((row) => row.name)).toEqual(['AREA-A plan', 'AREA-B plan']);
    expect(doc.systems?.drawings?.drawingOrder).toEqual(rows.map((row) => row.id));
    const record = drawingOf(doc, rows[0]?.id as string);
    expect(record).toMatchObject({ viewStyle: 'equip', paper: 'A1', border: 'frame', revision: 0, clouds: [], source: { kind: 'volume' } });
    expect(record.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(record.svgHash).toBe(rows[0]?.svgSha256);
    expect(Object.keys(record.objects)).toEqual(['equipment-1', 'equipment-2']);
    expect(rows[0]?.labels).toEqual(expect.arrayContaining(['P-101', 'Feed pump', 'TOP EL +800', 'P-102']));
    expect(rows[1]?.labels).toEqual(['V-101', 'Feed drum', 'TOP EL +4000']);
    expect(rows.map((row) => row.objects)).toEqual([2, 1]);
  });

  it('is pure: the input document is not touched, ids are step-scoped', () => {
    const doc = styled();
    const before = structuredClone(doc);
    const result = execute(doc, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'equip' });
    expect(doc).toEqual(before);
    expect(result.affected[0]).toMatch(/^drawing-\d+\.1$/);
  });

  it('exports byte-identical svg and dxf for the same document (determinism, VC-S3P-31)', () => {
    const { doc, rows } = create(styled(), { volume: 'AREA-A', viewStyle: 'equip', views: ['plan', 'elevation'] });
    const first = exported(doc, rows[0]?.id as string, ['svg', 'dxf']);
    const second = exported(doc, 'AREA-A plan + elevation south', ['svg', 'dxf']);
    expect(second.files.map((file) => file.sha256)).toEqual(first.files.map((file) => file.sha256));
    expect(first.files.map((file) => file.name)).toEqual(['AREA-A_plan___elevation_south.svg', 'AREA-A_plan___elevation_south.dxf']);
    expect(first.upToDate).toBe(true);
    expect(first.matchesRecord).toBe(true);
    expect(first.files[0]?.sha256).toBe(rows[0]?.svgSha256);
    const svg = first.files[0]?.content as string;
    expect(svg).toContain('NOT FOR CONSTRUCTION');
    expect(svg).toContain('PLAN  1:');
    const dxf = first.files[1]?.content as string;
    expect(dxf).toContain('AC1009');
    expect(dxf).toContain('DRW-EQUIPMENT');
    expect(dxf).toContain('DRW-GRID');
    expect(dxf).toContain('DRW-DIM');
  });

  it('dimensions each object to the nearest grid line (x and y) and elevations are texts', () => {
    const { doc, rows } = create(styled(), { volume: 'AREA-A', viewStyle: 'equip' });
    const labels = exported(doc, rows[0]?.id as string).labels;
    const dims = labels.filter((label) => label.kind === 'dimension');
    expect(dims.map((label) => [label.objectId, label.text])).toEqual([
      ['equipment-1', '500'],
      ['equipment-1', '2000'],
      ['equipment-2', '600'],
      ['equipment-2', '1000'],
    ]);
    expect(labels.filter((label) => label.kind === 'elevation').map((label) => label.text)).toEqual(['TOP EL +800', 'TOP EL +800']);
  });

  it('dimensions to the nearest other equipment centre with to equipment_centres', () => {
    const doc = apply(scene(), 'define_view_style', {
      id: 'centres',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true }, dimension: { to: 'equipment_centres' } }],
    });
    const { doc: made, rows } = create(doc, { volume: 'AREA-A', viewStyle: 'centres' });
    const dims = exported(made, rows[0]?.id as string).labels.filter((label) => label.kind === 'dimension');
    expect(dims.map((label) => label.text)).toEqual(['2400', '1000', '2400', '1000']);
  });

  it('draws section (cut removes the model nearer), elevation, detail (window only) views', () => {
    const { doc, rows } = create(styled(), {
      volume: 'AREA-A',
      viewStyle: 'equip',
      views: [
        { view: 'section', direction: 'south', cutAt: 100000 },
        { view: 'elevation', direction: 'north' },
        { view: 'detail', window: { min: [-700, -500], max: [700, 500] } },
      ],
    });
    expect(rows[0]?.name).toBe('AREA-A section south + elevation north + detail');
    const labels = exported(doc, rows[0]?.id as string).labels.filter((label) => label.kind === 'label' && label.text.startsWith('P-'));
    expect(labels.filter((label) => label.view === 'section south')).toEqual([]);
    expect(labels.filter((label) => label.view === 'elevation north').map((label) => label.text)).toEqual(['P-101', 'P-102']);
    expect(labels.filter((label) => label.view === 'detail').map((label) => label.text)).toEqual(['P-101']);
  });

  it('puts bom and nozzle schedule tables, key plan and a border switch on the sheet', () => {
    const { doc, rows } = create(styled(), {
      volume: ['AREA-A', 'AREA-B'],
      viewStyle: 'equip',
      reports: ['bom', 'nozzle_schedule'],
      paper: 'A3',
    });
    const id = rows[0]?.id as string;
    expect(exported(doc, id).files[0]?.content).toContain('BILL OF MATERIALS');
    expect(exported(doc, id).files[0]?.content).toContain('NOZZLE SCHEDULE');
    const keyed = apply(doc, 'add_key_plan', { drawingId: 'AREA-A plan', volumes: ['AREA-A', 'AREA-B'] });
    const record = drawingOf(keyed, id);
    expect(record.keyPlan).toHaveLength(2);
    expect(record.revision).toBe(0);
    expect(record.svgHash).not.toBe(drawingOf(doc, id).svgHash);
    expect(exported(keyed, id).files[0]?.content).toContain('KEY PLAN');
    expect(exported(keyed, id).matchesRecord).toBe(true);
    const bare = apply(keyed, 'set_drawing_template', { border: 'none' });
    expect(exported(bare, id).files[0]?.content).not.toContain('NOT FOR CONSTRUCTION');
    expect(Object.values(bare.systems?.drawings?.drawings ?? {}).map((drawing) => drawing.border)).toEqual(['none', 'none']);
    const small = data<{ drawings: Array<{ name: string; paper: string; border: string }> }>(keyed, 'set_drawing_template', {
      drawingIds: ['AREA-B plan'],
      paper: 'A4',
    });
    expect(small.drawings).toMatchObject([{ name: 'AREA-B plan', paper: 'A4', border: 'frame' }]);
  });

  it('uses hidden, centre line and colour graphics in svg and dxf', () => {
    const doc = apply(scene(), 'define_view_style', {
      id: 'g',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { hidden: true, centreLine: true, colour: 'red' } }],
    });
    const { doc: made, rows } = create(doc, { volume: 'AREA-A', viewStyle: 'g' });
    const out = exported(made, rows[0]?.id as string, ['svg', 'dxf']);
    expect(out.files[0]?.content).toContain('class="hidden" stroke="#dd0000"');
    expect(out.files[0]?.content).toContain('class="centre" stroke="#dd0000"');
    expect(out.files[1]?.content).toContain('DRW-EQUIPMENT-HIDDEN');
    expect(out.files[1]?.content).toContain('DRW-EQUIPMENT-CENTRE');
    expect(out.files[1]?.content).toContain('DASHED');
    const single = apply(scene(), 'define_view_style', {
      id: 's',
      rules: [{ filter: { kinds: ['equipment'] }, graphic: { single: true } }],
    });
    const lines = create(single, { volume: 'AREA-A', viewStyle: 's' });
    expect(exported(lines.doc, lines.rows[0]?.id as string).files[0]?.content).toMatch(/<line [^>]*class="visible"/);
  });

  it('reports an overflow when the given scale is larger than the sheet', () => {
    const { doc, rows } = create(styled(), { volume: 'AREA-A', viewStyle: 'equip', scale: 1, paper: 'A4' });
    expect(rows[0]?.fits).toBe(false);
    expect(exported(doc, rows[0]?.id as string).fits).toBe(false);
    expect(execute(styled(), 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'equip', scale: 1, paper: 'A4' }).summary).toContain(
      'DRW_OVERFLOW',
    );
  });

  it('refuses bad input with stable codes and leaves the document unchanged', () => {
    const doc = styled();
    expectRefusal(doc, 'create_volume_drawings', { volume: 'NOPE', viewStyle: 'equip' }, 'DRW_VOLUME_UNKNOWN', 'volume');
    expectRefusal(doc, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'nope' }, 'DRW_STYLE_UNKNOWN', 'viewStyle');
    expectRefusal(doc, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'equip', views: ['detail'] }, 'DRW_VIEW_INVALID', 'views');
    expectRefusal(
      doc,
      'create_volume_drawings',
      { volume: 'AREA-A', viewStyle: 'equip', views: [{ view: 'plan', window: { min: [0, 0], max: [1, 1] } }] },
      'DRW_VIEW_INVALID',
    );
    const keepOut = apply(doc, 'define_space', { name: 'KO', kind: 'keep_out', box: { min: [0, 0, 0], max: [1, 1, 1] } });
    expectRefusal(keepOut, 'create_volume_drawings', { volume: 'KO', viewStyle: 'equip' }, 'DRW_VOLUME_UNKNOWN');
    const { doc: made } = create(doc, { volume: 'AREA-A', viewStyle: 'equip' });
    expectRefusal(made, 'create_volume_drawings', { volume: ['AREA-B', 'AREA-A'], viewStyle: 'equip' }, 'DRW_DRAWING_EXISTS');
    const inches = apply(doc, 'set_units', { units: 'in' });
    expectRefusal(inches, 'create_volume_drawings', { volume: 'AREA-A', viewStyle: 'equip' }, 'DRW_UNITS_UNSUPPORTED');
    expectRefusal(doc, 'export_volume_drawing', { drawingId: 'nope' }, 'DRW_DRAWING_UNKNOWN');
    expectRefusal(doc, 'add_key_plan', { drawingId: 'nope', volumes: ['AREA-A'] }, 'DRW_DRAWING_UNKNOWN');
    expectRefusal(made, 'add_key_plan', { drawingId: 'AREA-A plan', volumes: ['KO'] }, 'DRW_VOLUME_UNKNOWN');
    expectRefusal(made, 'set_drawing_template', {}, 'DRW_PAPER_INVALID');
    expectRefusal(doc, 'set_drawing_template', { border: 'none' }, 'DRW_NO_DRAWINGS');
    expectRefusal(made, 'set_drawing_template', { border: 'none', drawingIds: ['nope'] }, 'DRW_DRAWING_UNKNOWN');
  });

  it('refuses an attached volume whose host is gone', () => {
    const attached = apply(styled(), 'attach_space', {
      objectId: 'P-101',
      kind: 'drawing_volume',
      name: 'FOLLOW',
      offset: [0, 0, 0],
      size: [3000, 3000, 3000],
    });
    const { doc: made } = create(attached, { volume: 'FOLLOW', viewStyle: 'equip' });
    const gone = apply(made, 'delete_building_element', { elementIds: ['equipment-1'] });
    expectRefusal(
      gone,
      'create_volume_drawings',
      { volume: 'FOLLOW', viewStyle: 'equip', views: ['elevation'] },
      'DRW_VOLUME_HOST_MISSING',
    );
  });
});
