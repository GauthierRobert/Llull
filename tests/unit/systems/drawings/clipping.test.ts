/** Round 3 regressions (probes of the re-review): details larger than the volume, bodies cut by a section or by the window, own-shell hidden lines, prism clipping, dangling query drawings. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { create, scene } from './fixtures';

interface Exported {
  upToDate: boolean;
  matchesRecord: boolean;
  files: Array<{ content: string }>;
}
interface Refresh {
  outOfDate: Array<{ name: string }>;
}

const exportOf = (doc: CadDocument, id: string, formats: string[] = ['dxf']): Exported =>
  data<Exported>(doc, 'export_volume_drawing', { drawingId: id, formats });

/** Number of DXF entities on layers whose name starts with `prefix`. */
function layerEntities(dxf: string, prefix: string): number {
  const rows = dxf.split(/\r?\n/).map((row) => row.trim());
  return rows.filter((row, index) => rows[index - 1] === '8' && row.startsWith(prefix)).length;
}

const styleOf = (doc: CadDocument, graphic: Record<string, unknown> = { outline: true }): CadDocument =>
  apply(doc, 'define_view_style', { id: 's', rules: [{ filter: { kinds: ['equipment'] }, graphic }] });

describe('a detail window larger than the volume', () => {
  const pump = (): CadDocument => {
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
    doc = styleOf(doc);
    return create(doc, { volume: 'V', viewStyle: 's', views: ['plan', { view: 'detail', window: { min: [0, -1000], max: [3000, 1000] } }] })
      .doc;
  };

  it('never draws outside the volume, and the sheet follows nozzle changes', () => {
    const doc = pump();
    const id = Object.keys(doc.systems?.drawings?.drawings ?? {})[0] as string;
    expect(exportOf(doc, id)).toMatchObject({ upToDate: true, matchesRecord: true });
    for (const [name, changed] of [
      ['update_nozzle', apply(doc, 'update_nozzle', { equipment: 'P-1', mark: 'N1', projection: 900 })],
      ['delete_nozzle', apply(doc, 'delete_nozzle', { equipment: 'P-1', mark: 'N1' })],
    ] as const) {
      const out = exportOf(changed, id);
      const refreshed = data<Refresh>(changed, 'refresh_drawings', {}).outOfDate.length === 0;
      expect(out.upToDate, `${name}: export and refresh agree`).toBe(refreshed);
      if (out.upToDate) expect(out.matchesRecord, name).toBe(true);
    }
  });
});

describe('bodies cut by a section or by the window are still drawn', () => {
  const drums = (): CadDocument => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'Drum',
      mark: 'V-1',
      location: [0, 0],
      size: [1600, 1600, 4000],
      weight: 1,
      shape: 'vertical_vessel',
    });
    doc = apply(doc, 'define_space', { name: 'LOW', kind: 'drawing_volume', box: { min: [-2000, -2000, 0], max: [2000, 2000, 2000] } });
    doc = apply(doc, 'define_space', { name: 'ALL', kind: 'drawing_volume', box: { min: [-2000, -2000, 0], max: [2000, 2000, 5000] } });
    return styleOf(doc);
  };

  it.each([
    ['plan of a volume whose top cuts the drum', 'LOW', 'plan'],
    ['plan of the whole drum', 'ALL', 'plan'],
    ['section through the drum', 'ALL', { view: 'section', direction: 'south', cutAt: 0 }],
    ['section off centre', 'ALL', { view: 'section', direction: 'east', cutAt: 300 }],
    ['elevation of the cut drum', 'LOW', { view: 'elevation', direction: 'east' }],
  ] as const)('%s', (_name, volume, view) => {
    const made = create(drums(), { volume, viewStyle: 's', views: [view] });
    const id = made.rows[0]?.id as string;
    expect(made.rows[0]?.objects).toBe(1);
    expect(layerEntities(exportOf(made.doc, id).files[0]?.content as string, 'DRW-EQUIPMENT')).toBeGreaterThan(4);
  });

  it('a cut leaves cut lines on the cutting plane (a circle in the plan of the cut drum)', () => {
    const cut = create(drums(), { volume: 'LOW', viewStyle: 's', views: ['plan'] });
    const whole = create(drums(), { volume: 'ALL', viewStyle: 's', views: ['plan'] });
    const count = (made: typeof cut): number =>
      layerEntities(exportOf(made.doc, made.rows[0]?.id as string).files[0]?.content as string, 'DRW-EQUIPMENT');
    expect(count(cut)).toBeGreaterThan(count(whole));
  });
});

describe('a body behind its own shell is a hidden line', () => {
  it('draws the nozzle behind the vessel dashed when the style shows hidden lines', () => {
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
    doc = apply(doc, 'define_space', { name: 'V', kind: 'drawing_volume', box: { min: [-2000, -2000, 0], max: [3000, 2000, 2000] } });
    const out = (graphic: Record<string, unknown>): string => {
      const made = create(styleOf(doc, graphic), { volume: 'V', viewStyle: 's', views: [{ view: 'elevation', direction: 'west' }] });
      return exportOf(made.doc, made.rows[0]?.id as string).files[0]?.content as string;
    };
    expect(layerEntities(out({ outline: true, showHidden: true }), 'DRW-EQUIPMENT-HIDDEN')).toBeGreaterThan(0);
    expect(layerEntities(out({ outline: true }), 'DRW-EQUIPMENT-HIDDEN')).toBe(0);
  });
});

describe('a prism volume clips the outlines to its polygon in plan', () => {
  it('draws less of a body that crosses the polygon edge than the same body in a box volume', () => {
    let doc = apply(createEmptyDocument(), 'add_equipment', {
      name: 'Skid',
      mark: 'S-1',
      location: [1000, 0],
      size: [2000, 1000, 500],
      weight: 1,
    });
    doc = apply(doc, 'define_space', { name: 'BOX', kind: 'drawing_volume', box: { min: [-2000, -2000, 0], max: [4000, 2000, 2000] } });
    doc = apply(doc, 'define_space', {
      name: 'WEDGE',
      kind: 'drawing_volume',
      prism: {
        polygon: [
          [-2000, -2000],
          [1000, -2000],
          [1000, 2000],
          [-2000, 2000],
        ],
        zMin: 0,
        zMax: 2000,
      },
    });
    const made = create(styleOf(doc), { volume: ['BOX', 'WEDGE'], viewStyle: 's', views: ['plan'] });
    const [box, wedge] = made.rows.map((row) => exportOf(made.doc, row.id).files[0]?.content as string);
    expect(layerEntities(wedge as string, 'DRW-EQUIPMENT')).toBeGreaterThan(0);
    expect(layerEntities(wedge as string, 'DRW-EQUIPMENT')).toBeLessThanOrEqual(layerEntities(box as string, 'DRW-EQUIPMENT'));
  });
});

describe('a drawing of one object', () => {
  it('is reported by the integrity check once the object is deleted', () => {
    const doc = styleOf(scene());
    const made = apply(doc, 'create_drawings_by_query', { query: { kind: 'equipment', properties: { tag: 'P-102' } }, viewStyle: 's' });
    const gone = apply(made, 'delete_building_element', { elementIds: ['equipment-2'] });
    const findings = data<{ findings: Array<{ code: string; objectIds: string[]; message: string }> }>(
      gone,
      'check_integrity',
      {},
    ).findings;
    expect(findings).toMatchObject([{ code: 'INT_DANGLING_HOST', message: expect.stringContaining('object no longer exists') }]);
    expect(execute(made, 'check_integrity', {}).data).toMatchObject({ findings: [] });
  });
});

describe('a body that yields no edges', () => {
  it('is drawn as its clipped box instead of vanishing', () => {
    const doc = styleOf(scene());
    const body = doc.entities['equipment-1:body'] as CadDocument['entities'][string];
    const flat = { ...doc, entities: { ...doc.entities, 'equipment-1:body': { ...body, size: [0, 0, 0] } as never } } as CadDocument;
    const made = apply(flat, 'create_drawings_by_query', {
      query: { kind: 'equipment', properties: { tag: 'P-101' } },
      viewStyle: 's',
      margin: 100,
    });
    const id = made.systems?.drawings?.drawingOrder[0] as string;
    expect(Object.keys(made.systems?.drawings?.drawings[id]?.objects ?? {})).toEqual(['equipment-1']);
    expect(layerEntities(exportOf(made, id).files[0]?.content as string, 'DRW-EQUIPMENT')).toBeGreaterThan(0);
  });
});
