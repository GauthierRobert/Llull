/** Structures and building categories without boxes, true outlines, report tables, batch update filters, dropped key plan volumes. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';
import { SLICE_SEEDS } from '../../../helpers/pluginSliceSeeds';
import { gratedFrame, rect } from '../../plant/structures/accessFixtures';
import { create, drawingOf, scene, styled } from './fixtures';

function structures(): CadDocument {
  let doc = gratedFrame().doc;
  doc = apply(doc, 'add_level', { name: 'Platform', elevation: 5000, height: 3000 });
  doc = apply(doc, 'add_slab', { boundary: rect(0, 0, 3000, 2000), thickness: 30, levelId: 'level-2' });
  doc = apply(doc, 'add_ladder', { base: [1500, -250, 0], facing: [0, 1], attachTo: 'slab-1', fallProtection: 'cage', levelId: 'level-1' });
  doc = apply(doc, 'add_footing', { location: [500, 500], width: 800, length: 800, thickness: 300, levelId: 'level-1' });
  return apply(doc, 'define_space', {
    name: 'ALL',
    kind: 'drawing_volume',
    box: { min: [-2000, -2000, -2000], max: [20000, 20000, 20000] },
  });
}

describe('every discipline of a volume is drawn', () => {
  it('gratings, ladders, slabs and footings appear with their marks and kinds', () => {
    const doc = apply(structures(), 'define_view_style', {
      id: 'access',
      rules: [{ filter: { kinds: ['grating', 'ladder', 'slab', 'footing'] }, graphic: { outline: true }, label: ['{kind} {tag}'] }],
    });
    const made = create(doc, { volume: 'ALL', viewStyle: 'access', paper: 'A0' });
    const labels = made.rows[0]?.labels ?? [];
    const marks = (kind: string): string[] =>
      Object.values(doc.building?.elements ?? {})
        .filter((element) => element.category === kind)
        .map((element) => `${kind} ${element.mark}`);
    for (const kind of ['grating', 'ladder', 'slab', 'footing']) {
      expect(marks(kind).length, kind).toBeGreaterThan(0);
      for (const text of marks(kind)) expect(labels, text).toContain(text);
    }
    expect(Object.keys(drawingOf(made.doc, made.rows[0]?.id as string).objects)).toEqual(
      expect.arrayContaining(['ladder-1', 'slab-1', 'grating-1']),
    );
  });

  it('the structural framing plan draws members, columns and the access elements', () => {
    const made = create(structures(), { volume: 'ALL', viewStyle: 'structural_framing_plan', paper: 'A0' });
    const ids = Object.keys(drawingOf(made.doc, made.rows[0]?.id as string).objects);
    expect(ids.some((id) => id.startsWith('member'))).toBe(true);
    expect(ids.some((id) => id.startsWith('grating'))).toBe(true);
    expect(ids).toContain('ladder-1');
  });
});

describe('true outlines', () => {
  it('draw the evaluated bodies as edges, not as boxes', () => {
    const { doc, rows } = create(styled(), { volume: 'AREA-A', viewStyle: 'equip' });
    const dxf = data<{ files: Array<{ content: string }> }>(doc, 'export_volume_drawing', { drawingId: rows[0]?.id, formats: ['dxf'] })
      .files[0]?.content as string;
    expect(dxf).toContain('DRW-EQUIPMENT');
    expect(dxf).toContain('LINE');
  });

  it('a section keeps the edges of the kept side only and is deterministic', () => {
    const made = create(styled(), {
      volume: 'AREA-A',
      viewStyle: 'equip',
      views: [{ view: 'section', direction: 'south', cutAt: 100000 }],
    });
    const svg = (): string =>
      data<{ files: Array<{ content: string }> }>(made.doc, 'export_volume_drawing', { drawingId: made.rows[0]?.id }).files[0]
        ?.content as string;
    expect(svg()).not.toContain('class="visible"');
    expect(svg()).toBe(svg());
  });
});

describe('report tables', () => {
  it('lists equipment, lines, supports and cables of the volume (header only where the discipline is absent)', () => {
    const { doc, rows } = create(styled(), {
      volume: 'AREA-A',
      viewStyle: 'equip',
      reports: ['equipment_list', 'line_list', 'support_bom', 'cable_schedule', 'bom'],
      paper: 'A2',
    });
    const svg = data<{ files: Array<{ content: string }> }>(doc, 'export_volume_drawing', { drawingId: rows[0]?.id }).files[0]
      ?.content as string;
    for (const title of ['EQUIPMENT LIST', 'LINE LIST', 'SUPPORT BOM', 'CABLE SCHEDULE', 'BILL OF MATERIALS']) expect(svg).toContain(title);
    expect(svg).toContain('Feed pump');
    expect(svg).toContain('650');
  });
});

describe('cable schedule', () => {
  it('lists the cables routed over the trays of the volume', () => {
    const built = (SLICE_SEEDS['electrical'] as { build: () => CadDocument }).build();
    const doc = apply(built, 'define_space', {
      name: 'ALL',
      kind: 'drawing_volume',
      box: { min: [-100000, -100000, -1000], max: [100000, 100000, 100000] },
    });
    const made = create(doc, {
      volume: 'ALL',
      viewStyle: 'cable_tray_plan',
      reports: ['cable_schedule', 'support_bom', 'line_list'],
      paper: 'A0',
    });
    const svg = data<{ files: Array<{ content: string }> }>(made.doc, 'export_volume_drawing', { drawingId: made.rows[0]?.id }).files[0]
      ?.content as string;
    expect(svg).toContain('CABLE SCHEDULE');
    const cable = Object.values(doc.systems?.electrical?.cables ?? {})[0];
    if (cable !== undefined) expect(svg).toContain(cable.tag);
  });
});

describe('batch update', () => {
  const moved = (): CadDocument => {
    const made = create(styled(), { volume: ['AREA-A', 'AREA-B'], viewStyle: 'equip' }).doc;
    return apply(apply(made, 'move_building_element', { elementIds: ['equipment-1'], delta: [0, 100] }), 'move_building_element', {
      elementIds: ['equipment-3'],
      delta: [100, 0],
    });
  };

  it('regenerates every out-of-date drawing with no ids and narrows by volume and by view style', () => {
    const doc = moved();
    expect((execute(doc, 'update_drawings', {}).data as { regenerated: unknown[] }).regenerated).toHaveLength(2);
    expect(
      (execute(doc, 'update_drawings', { volumes: ['AREA-B'] }).data as { regenerated: Array<{ volume: string }> }).regenerated,
    ).toMatchObject([{ volume: 'AREA-B' }]);
    expect(execute(doc, 'update_drawings', { viewStyles: ['nothing'] })).toMatchObject({
      rejected: true,
      error: { code: 'DRW_STYLE_UNKNOWN' },
    });
    expect(execute(doc, 'update_drawings', { volumes: ['NOPE'] })).toMatchObject({ rejected: true, error: { code: 'DRW_VOLUME_UNKNOWN' } });
    expect((execute(doc, 'update_drawings', { viewStyles: ['piping_plan'] }).data as { regenerated: unknown[] }).regenerated).toEqual([]);
    expect(
      (execute(doc, 'update_drawings', { volumes: ['AREA-A'], viewStyles: ['equip'] }).data as { regenerated: unknown[] }).regenerated,
    ).toHaveLength(1);
  });
});

describe('volumes and key plan volumes', () => {
  it('a volume given by id and by name makes one drawing', () => {
    const doc = styled();
    const id = Object.keys(doc.systems?.spaces?.spaces ?? {})[0] as string;
    expect(create(doc, { volume: [id, 'AREA-A'], viewStyle: 'equip' }).rows).toHaveLength(1);
  });

  it('update reports the key plan volumes that no longer exist', () => {
    let { doc } = create(styled(), { volume: 'AREA-A', viewStyle: 'equip' });
    doc = apply(doc, 'add_key_plan', { drawingId: 'AREA-A plan', volumes: ['AREA-A', 'AREA-B'] });
    doc = apply(doc, 'delete_space', { spaceId: 'AREA-B' });
    const result = data<{ regenerated: Array<{ droppedKeyPlanVolumes: string[] }> }>(doc, 'update_drawings', {});
    expect(result.regenerated).toHaveLength(1);
    expect(result.regenerated[0]?.droppedKeyPlanVolumes).toHaveLength(1);
  });
});

describe('scene sanity', () => {
  it('the scene still has three pieces of equipment', () => {
    expect(Object.keys(scene().building?.elements ?? {}).filter((id) => id.startsWith('equipment'))).toHaveLength(3);
  });
});
