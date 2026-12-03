/** Regression suite of the cad-reviewer round: refresh, export and update must agree (no false "up to date"), views hash what they show, prisms test the polygon, limits round-trip, purity. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { create, drawingOf, scene, styled } from './fixtures';
import { drawingsDoc } from './seedDocs';

interface Exported {
  upToDate: boolean;
  matchesRecord: boolean;
}
interface Refresh {
  outOfDate: Array<{ name: string }>;
}

/** For every drawing: refresh says current exactly when the export matches the stored record. */
function agree(doc: CadDocument): void {
  const out = new Set(data<Refresh>(doc, 'refresh_drawings', {}).outOfDate.map((row) => row.name));
  for (const record of Object.values(doc.systems?.drawings?.drawings ?? {})) {
    const exported = data<Exported>(doc, 'export_volume_drawing', { drawingId: record.id });
    expect(!out.has(record.name), `${record.name}: refresh`).toBe(exported.upToDate);
    // never a false "up to date": a sheet that is current draws the stored bytes (a depth-only move may flag a sheet whose picture is identical)
    if (exported.upToDate) expect(exported.matchesRecord, `${record.name}: matchesRecord`).toBe(true);
  }
}

describe('refresh, export and update agree after every kind of change', () => {
  const base = (): CadDocument => {
    let doc = apply(styled(), 'define_label_rule', { id: 'who', template: '{name}' });
    doc = apply(doc, 'define_view_style', {
      id: 'by_rule',
      rules: [
        {
          filter: { kinds: ['equipment'] },
          graphic: { outline: true },
          label: 'who',
          dimension: { to: 'equipment_centres', elevations: true },
        },
      ],
    });
    doc = create(doc, {
      volume: ['AREA-A', 'AREA-B'],
      viewStyle: 'equip',
      views: ['plan', { view: 'section', direction: 'south', cutAt: 400 }],
      reports: ['equipment_list'],
    }).doc;
    return create(doc, { volume: 'AREA-A', viewStyle: 'by_rule', views: ['elevation'] }).doc;
  };
  const mutations: Array<[string, (doc: CadDocument) => CadDocument]> = [
    ['project name', (doc) => apply(doc, 'set_project_info', { name: 'RENAMED PROJECT' })],
    ['move in the shown half', (doc) => apply(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [0, 100] })],
    ['move equipment centres', (doc) => apply(doc, 'move_building_element', { elementIds: ['equipment-2'], delta: [10, 0] })],
    ['label rule', (doc) => apply(doc, 'define_label_rule', { id: 'who', template: '{tag}' })],
    [
      'style',
      (doc) => apply(doc, 'define_view_style', { id: 'equip', rules: [{ filter: { kinds: ['equipment'] }, graphic: { hidden: true } }] }),
    ],
    ['new grid line', (doc) => apply(doc, 'add_grid_line', { start: [100, -1000], end: [100, 5000], label: 'Z' })],
    [
      'new equipment',
      (doc) => apply(doc, 'add_equipment', { name: 'Skid', mark: 'SK-1', location: [500, 3000], size: [800, 800, 500], weight: 1 }),
    ],
    ['delete equipment', (doc) => apply(doc, 'delete_building_element', { elementIds: ['equipment-1'] })],
    ['nothing', (doc) => doc],
  ];

  it.each(mutations)('%s', (_name, mutate) => {
    agree(mutate(base()));
  });

  it('a project rename makes the drawings out of date and update regenerates them', () => {
    const renamed = apply(base(), 'set_project_info', { name: 'RENAMED PROJECT' });
    expect(data<Refresh>(renamed, 'refresh_drawings', {}).outOfDate).toHaveLength(3);
    const updated = apply(renamed, 'update_drawings', {});
    agree(updated);
    expect(data<Refresh>(updated, 'refresh_drawings', {}).outOfDate).toEqual([]);
  });
});

/** A shape change that keeps every box: a boss inside the envelope of P-101 (a new entity of the same element). */
function withBoss(doc: CadDocument): CadDocument {
  const body = doc.entities['equipment-1:body'] as CadDocument['entities'][string];
  const element = doc.building?.elements['equipment-1'] as NonNullable<CadDocument['building']>['elements'][string];
  return {
    ...doc,
    entities: {
      ...doc.entities,
      'equipment-1:boss': { ...body, id: 'equipment-1:boss', position: [100, 50, 750], size: [200, 150, 100] } as never,
    },
    building: {
      ...doc.building!,
      elements: { ...doc.building!.elements, 'equipment-1': { ...element, entityIds: [...element.entityIds, 'equipment-1:boss'] } },
    },
  } as CadDocument;
}

describe('a shape change that keeps the boxes is seen', () => {
  const made = (): { doc: CadDocument; id: string } => {
    const result = create(styled(), { volume: 'AREA-A', viewStyle: 'equip', views: ['plan'] });
    return { doc: result.doc, id: result.rows[0]?.id as string };
  };

  it('marks the drawing out of date, and the export differs from the record', () => {
    const { doc, id } = made();
    const changed = withBoss(doc);
    expect(data<Refresh>(changed, 'refresh_drawings', {}).outOfDate.map((row) => row.name)).toEqual(['AREA-A plan']);
    expect(data<Exported>(changed, 'export_volume_drawing', { drawingId: id })).toMatchObject({ upToDate: false, matchesRecord: false });
    agree(changed);
    expect(drawingOf(apply(changed, 'update_drawings', {}), id).clouds).toHaveLength(1);
  });

  it('leaves a drawing that does not show the object alone', () => {
    const { doc } = made();
    const other = create(doc, { volume: 'AREA-B', viewStyle: 'equip' }).doc;
    expect(data<Refresh>(withBoss(other), 'refresh_drawings', {}).outOfDate.map((row) => row.name)).toEqual(['AREA-A plan']);
  });
});

describe('inter-object hidden lines', () => {
  /** A tall block in front of (south of) a pump, seen from the south: the pump lies behind it. */
  const hiding = (extra: Record<string, unknown>): { svg: string; dxf: string } => {
    let doc = apply(scene(), 'add_equipment', { name: 'Wall', mark: 'W-1', location: [0, -800], size: [3000, 200, 3000], weight: 1 });
    doc = apply(doc, 'define_view_style', { id: 'h', rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true, ...extra } }] });
    const made = create(doc, { volume: 'AREA-A', viewStyle: 'h', views: [{ view: 'elevation', direction: 'south' }] });
    const out = data<{ files: Array<{ content: string }> }>(made.doc, 'export_volume_drawing', {
      drawingId: made.rows[0]?.id,
      formats: ['svg', 'dxf'],
    });
    return { svg: out.files[0]?.content as string, dxf: out.files[1]?.content as string };
  };

  it('removes the parts of an object behind another by default and draws them dashed with showHidden', () => {
    const removed = hiding({});
    const dashed = hiding({ showHidden: true });
    expect(removed.dxf).not.toContain('DRW-EQUIPMENT-HIDDEN');
    expect(dashed.dxf).toContain('DRW-EQUIPMENT-HIDDEN');
    expect(dashed.svg).toContain('class="hidden"');
    expect(removed.svg).not.toContain('class="hidden"');
    expect(dashed.svg).toBe(hiding({ showHidden: true }).svg);
  });

  it('moving the occluder makes the sheet out of date even though the occluded object did not change', () => {
    let doc = apply(scene(), 'add_equipment', { name: 'Wall', mark: 'W-1', location: [0, -800], size: [3000, 200, 3000], weight: 1 });
    doc = apply(doc, 'define_view_style', { id: 'h', rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true } }] });
    const made = create(doc, { volume: 'AREA-A', viewStyle: 'h', views: [{ view: 'elevation', direction: 'south' }] }).doc;
    const moved = apply(made, 'move_building_element', { elementIds: ['equipment-4'], delta: [5000, 0] });
    expect(data<Refresh>(moved, 'refresh_drawings', {}).outOfDate).toHaveLength(1);
    agree(moved);
  });
});

describe('a multi-entity object with a detail window larger than the volume', () => {
  const pumpWithNozzle = (): CadDocument => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'Pump',
      mark: 'P-1',
      location: [0, 0],
      size: [1200, 600, 800],
      weight: 650,
    });
    doc = apply(doc, 'add_nozzle', {
      equipment: 'P-1',
      mark: 'N1',
      dn: 100,
      rating: 'CL150',
      facing: 'RF',
      location: { on: 'free', position: [1100, 0, 400], direction: [1, 0, 0] },
      projection: 500,
    });
    doc = apply(doc, 'define_space', { name: 'V', kind: 'drawing_volume', box: { min: [-1000, -1000, 0], max: [1000, 1000, 2000] } });
    doc = apply(doc, 'define_view_style', { id: 's', rules: [{ filter: { kinds: ['equipment'] }, graphic: { outline: true } }] });
    return create(doc, { volume: 'V', viewStyle: 's', views: ['plan', { view: 'detail', window: { min: [0, -1000], max: [3000, 1000] } }] })
      .doc;
  };
  const mutations: Array<[string, (doc: CadDocument) => CadDocument]> = [
    ['update_nozzle', (doc) => apply(doc, 'update_nozzle', { equipment: 'P-1', mark: 'N1', projection: 900 })],
    ['delete_nozzle', (doc) => apply(doc, 'delete_nozzle', { equipment: 'P-1', mark: 'N1' })],
    ['move the pump', (doc) => apply(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] })],
  ];

  it.each(mutations)('%s: refresh, export and update agree', (_name, mutate) => {
    agree(mutate(pumpWithNozzle()));
  });
});

describe('a view hashes only what it shows', () => {
  const section = (): { doc: CadDocument; id: string } => {
    const made = create(styled(), { volume: 'AREA-A', viewStyle: 'equip', views: [{ view: 'section', direction: 'south', cutAt: 400 }] });
    return { doc: made.doc, id: made.rows[0]?.id as string };
  };

  it('moving equipment that lies wholly on the removed side of a section leaves the sheet up to date', () => {
    const { doc } = section();
    const moved = apply(doc, 'move_building_element', { elementIds: ['equipment-1'], delta: [100, 0] });
    expect(data<Refresh>(moved, 'refresh_drawings', {}).outOfDate).toEqual([]);
    agree(moved);
    expect(execute(moved, 'update_drawings', {}).document).toBe(moved);
  });

  it('moving equipment on the kept side makes it out of date with a cloud over it', () => {
    const { doc, id } = section();
    const moved = apply(doc, 'move_building_element', { elementIds: ['equipment-2'], delta: [100, 0] });
    expect(data<Refresh>(moved, 'refresh_drawings', {}).outOfDate).toHaveLength(1);
    expect(drawingOf(apply(moved, 'update_drawings', {}), id).clouds).toHaveLength(1);
  });

  it('an object outside the detail window does not change a detail sheet', () => {
    const made = create(styled(), {
      volume: 'AREA-A',
      viewStyle: 'equip',
      views: [{ view: 'detail', window: { min: [-700, -500], max: [700, 500] } }],
    });
    const moved = apply(made.doc, 'move_building_element', { elementIds: ['equipment-2'], delta: [100, 0] });
    expect(data<Refresh>(moved, 'refresh_drawings', {}).outOfDate).toEqual([]);
  });

  it('a detail view is enlarged: its scale is smaller than the scale of the plan beside it', () => {
    const made = create(styled(), {
      volume: 'AREA-A',
      viewStyle: 'equip',
      views: ['plan', { view: 'detail', window: { min: [-700, -500], max: [700, 500] } }],
    });
    const out = data<{ files: Array<{ content: string }> }>(made.doc, 'export_volume_drawing', { drawingId: made.rows[0]?.id }).files[0]
      ?.content as string;
    const scales = [...out.matchAll(/(PLAN|DETAIL)  1:(\d+)/g)].map((match) => [match[1], Number(match[2])] as const);
    expect(scales.map(([name]) => name)).toEqual(['PLAN', 'DETAIL']);
    expect((scales[1] as readonly [string, number])[1]).toBeLessThan((scales[0] as readonly [string, number])[1]);
  });
});

describe('prism volumes test the polygon, not its bounding box', () => {
  it('an L-shaped volume leaves out the equipment standing in its notch', () => {
    const doc = apply(styled(), 'define_space', {
      name: 'L-AREA',
      kind: 'drawing_volume',
      prism: {
        polygon: [
          [1000, -1000],
          [4000, -1000],
          [4000, 5000],
          [-1000, 5000],
          [-1000, 2500],
          [1000, 2500],
        ],
        zMin: 0,
        zMax: 6000,
      },
    });
    const made = create(doc, { volume: ['L-AREA', 'AREA-A'], viewStyle: 'equip' });
    expect(made.rows.map((row) => [row.name, row.labels.filter((text) => /^P-/.test(text))])).toEqual([
      ['L-AREA plan', ['P-102']],
      ['AREA-A plan', ['P-101', 'P-102']],
    ]);
  });
});

describe('what a command accepts loads again', () => {
  it('a style at the schema maxima survives save and load; one beyond them is a rejected parameter', () => {
    const kinds = Array.from({ length: 40 }, (_, index) => `k${String(index).padStart(2, '0')}`.padEnd(60, 'x'));
    const labels = Array.from({ length: 10 }, (_, index) => `${String(index)}{tag}`.padEnd(120, '-'));
    const rule = { filter: { kinds }, graphic: { outline: true }, label: labels };
    const doc = apply(scene(), 'define_view_style', {
      id: 'max',
      rules: Array.from({ length: 40 }, () => rule),
      defaultViews: ['plan', 'elevation', 'section', 'elevation'],
    });
    const back = deserializeDocument(serializeDocument(doc));
    expect(back.systems?.drawings?.viewStyles['max']?.rules).toHaveLength(40);
    expect(execute(scene(), 'define_view_style', { id: 'big', rules: [{ ...rule, label: [...labels, 'x'] }] }).rejected).toBe(true);
    expect(
      execute(scene(), 'define_view_style', { id: 'big', rules: [{ ...rule, filter: { kinds: [...kinds, 'extra'] } }] }).rejected,
    ).toBe(true);
    expect(execute(scene(), 'define_view_style', { id: 'big', rules: [{ ...rule, filter: { kinds: ['k'.repeat(61)] } }] }).rejected).toBe(
      true,
    );
  });

  it('load refuses what the commands refuse', () => {
    const drawingKeys = Object.keys(drawingsDoc().systems?.drawings?.drawings ?? {});
    const cases: Array<[string, Array<string | number>, unknown, string]> = [
      ['dangling label rule', ['viewStyles', 'equip', 'rules', 0, 'label'], ['gone'], 'label rule'],
      ['bad inline template', ['viewStyles', 'equip', 'rules', 0, 'label'], ['{nope}'], 'unknown field'],
      ['single with outline', ['viewStyles', 'equip', 'rules', 0, 'graphic'], { single: true, outline: true }, 'single and outline'],
      ['detail without window', ['viewStyles', 'equip', 'defaultViews'], [{ view: 'detail' }], 'detail view needs window'],
      [
        'plan with window',
        ['drawings', drawingKeys[0] as string, 'views'],
        [{ view: 'plan', window: { min: [0, 0], max: [1, 1] } }],
        'takes no window',
      ],
      ['unknown view style', ['drawings', drawingKeys[0] as string, 'viewStyle'], 'nope', 'view style nope'],
      ['duplicate name', ['drawings', drawingKeys[1] as string, 'name'], 'AREA-A plan', 'duplicate drawing name'],
    ];
    for (const [name, path, value, message] of cases) {
      const copy = structuredClone(drawingsDoc()) as unknown as { systems: { drawings: unknown } };
      let node = copy.systems.drawings as Record<string | number, unknown>;
      for (const key of path.slice(0, -1)) node = node[key] as Record<string | number, unknown>;
      node[path.at(-1) as string | number] = value;
      expect(() => deserializeDocument(serializeDocument(copy as unknown as CadDocument)), name).toThrow(message);
    }
  });
});

describe('purity', () => {
  /** Layout edits need a current drawing set; the others run after a move that makes AREA-A out of date. */
  const current = new Set(['add_key_plan', 'set_drawing_template']);
  const commands: Array<[string, Record<string, unknown>]> = [
    ['update_drawings', { volumes: ['AREA-A'] }],
    ['add_key_plan', { drawingId: 'AREA-B plan', volumes: ['AREA-A'] }],
    ['set_drawing_template', { border: 'none' }],
    ['define_view_style', { id: 'p', rules: [{ filter: { kinds: ['equipment'] }, label: '{tag}' }] }],
    ['define_label_rule', { id: 'p', template: '{tag}' }],
    ['delete_drawings', { drawingIds: ['AREA-B plan'] }],
    ['create_drawings_by_query', { query: { kind: 'equipment', properties: { tag: 'V-101' } }, viewStyle: 'equip' }],
    ['create_volume_drawings', { volume: 'AREA-B', viewStyle: 'equip', views: ['elevation'] }],
    ['refresh_drawings', {}],
    ['export_volume_drawing', { drawingId: 'AREA-A plan' }],
  ];

  it.each(commands)('%s does not touch its input', (name, params) => {
    const doc = current.has(name)
      ? drawingsDoc()
      : apply(drawingsDoc(), 'move_building_element', { elementIds: ['equipment-1'], delta: [0, 100] });
    const before = structuredClone(doc);
    const result = execute(doc, name, params);
    expect(result.rejected, result.summary).toBeUndefined();
    expect(doc).toEqual(before);
  });
});
