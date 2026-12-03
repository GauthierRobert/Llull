/** Wall placement positions (3 x 3), inclined sketch planes, mirror about the path and split_wall (S3P-STR-07). */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import { tiltFromNormal } from '@aec/building/elements/wallPlacement';
import type { OpeningElement, WallElement } from '@aec/building/types';
import type { TakeoffLine } from '@aec/building/quantities/takeoffBasics';
import type { IfcExport } from '@aec/building/exchange/ifcBuild';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { rawBuilding } from './elementEdits';

const wallOf = (doc: CadDocument, id = 'wall-1'): WallElement => {
  const element = doc.building?.elements[id];
  if (element?.category !== 'wall') throw new Error(id);
  return element;
};
const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const draw = (
  extra: Record<string, unknown> = {},
  points: number[][] = [
    [0, 0],
    [6000, 0],
  ],
): CadDocument => apply(mm(), 'draw_walls', { points, thickness: 200, height: 3000, ...extra });
const bounds = (doc: CadDocument, id = 'wall-1'): { min: number[]; max: number[] } => {
  const mesh = (doc.entities[wallOf(doc, id).entityIds[0] as string] as unknown as { mesh: { positions: number[] } }).mesh.positions;
  const min = [Infinity, Infinity, Infinity];
  const max = [-Infinity, -Infinity, -Infinity];
  for (let k = 0; k < mesh.length; k += 3)
    for (const a of [0, 1, 2]) {
      min[a] = Math.min(min[a] as number, mesh[k + a] as number);
      max[a] = Math.max(max[a] as number, mesh[k + a] as number);
    }
  return { min, max };
};

describe('vertical reference (3 x 3 placement positions)', () => {
  it('bottom (default), middle and top put the elevation on that part of the wall; baseOffset is the bottom', () => {
    expect(wallOf(draw({ baseOffset: 3000 }))).toMatchObject({ baseOffset: 3000 });
    expect(wallOf(draw({ baseOffset: 3000, verticalReference: 'middle' }))).toMatchObject({
      baseOffset: 1500,
      verticalReference: 'middle',
    });
    expect(wallOf(draw({ baseOffset: 3000, verticalReference: 'top' }))).toMatchObject({ baseOffset: 0, verticalReference: 'top' });
    expect(wallOf(draw({ verticalReference: 'bottom' })).verticalReference).toBeUndefined();
  });

  it('is held when the height changes; verticalReference changes keep the elevation; baseOffset overrides', () => {
    const doc = draw({ baseOffset: 3000, verticalReference: 'top' });
    expect(wallOf(apply(doc, 'update_wall', { wallId: 'wall-1', height: 2000 })).baseOffset).toBe(1000);
    const bottom = apply(doc, 'update_wall', { wallId: 'wall-1', verticalReference: 'bottom' });
    expect(wallOf(bottom)).toMatchObject({ baseOffset: 3000 });
    expect(wallOf(bottom).verticalReference).toBeUndefined();
    expect(wallOf(apply(doc, 'update_wall', { wallId: 'wall-1', height: 2000, baseOffset: 5 })).baseOffset).toBe(5 - 2000);
  });

  it('combines with justification: left + top = position 7 (top-left)', () => {
    const wall = wallOf(draw({ justification: 'left', verticalReference: 'top', baseOffset: 3000 }));
    expect(wall).toMatchObject({ start: [0, -100], baseOffset: 0, justification: 'left', verticalReference: 'top' });
  });
});

describe('inclined sketch plane (tilt)', () => {
  it('tiltDegrees leans the plane toward the left of the path: slant height along the plane, thickness normal to it', () => {
    const doc = draw({ tiltDegrees: 30 });
    expect(wallOf(doc).tilt).toBe(30);
    const { min, max } = bounds(doc);
    expect(max[2]).toBeCloseTo(3000 * Math.cos(Math.PI / 6) + 100 * Math.sin(Math.PI / 6), 6);
    expect(min[2]).toBeCloseTo(-100 * Math.sin(Math.PI / 6), 6);
    expect(max[1]).toBeCloseTo(3000 * Math.sin(Math.PI / 6) + 100 * Math.cos(Math.PI / 6), 6);
    expect(min[1]).toBeCloseTo(-100 * Math.cos(Math.PI / 6), 6);
    expect([min[0], max[0]]).toEqual([0, 6000]);
    expect(bounds(draw({ tiltDegrees: -30 })).min[1]).toBeCloseTo(-3000 * Math.sin(Math.PI / 6) - 100 * Math.cos(Math.PI / 6), 6);
  });

  it('planeNormal gives the same wall as the equivalent tilt (either normal direction)', () => {
    const n = [0, Math.sin(Math.PI / 6) * -1, Math.cos(Math.PI / 6) * 0 + 0];
    expect(n).toBeDefined();
    const tilt = 30;
    // normal of the plane leaning 30 degrees to the left of +X: sin z - cos left = [0, -cos30, sin30]
    const normal = [0, -Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    expect(tiltFromNormal([1, 0], normal)).toBeCloseTo(tilt, 9);
    expect(
      tiltFromNormal(
        [1, 0],
        normal.map((v) => -v),
      ),
    ).toBeCloseTo(tilt, 9);
    expect(tiltFromNormal([1, 0], [0, 1, 0])).toBe(0);
    const doc = draw({ planeNormal: normal }, [
      [0, 0],
      [6000, 0],
    ]);
    expect(wallOf(doc).tilt).toBeCloseTo(30, 9);
    expect(tiltFromNormal([1, 0], [1, 0, 0])).toMatch(/perpendicular/);
    expect(tiltFromNormal([1, 0], [0, 0, 0])).toMatch(/non-zero/);
    expect(tiltFromNormal([1, 0], [0, 0, 1])).toMatch(/at most 80/);
  });

  it('takeoff counts the slant area and the volume normal to the plane; IFC writes a tilted extrusion; vertical reference uses the rise', () => {
    const doc = draw({ tiltDegrees: 60 });
    const lines = (execute(doc, 'quantity_takeoff', {}).data as { lines: TakeoffLine[] }).lines;
    expect(lines.find((line) => line.key === 'wall.concrete.m2')?.quantity).toBeCloseTo(18, 6);
    expect(lines.find((line) => line.key === 'wall.concrete.m3')?.quantity).toBeCloseTo(3.6, 6);
    const ifc = (execute(doc, 'export_ifc', {}).data as IfcExport).ifc;
    expect(ifc).toContain('IFCWALL(');
    expect(ifc).toMatch(/IFCDIRECTION\(\(0\.,0\.866025,0\.5\)\)/);
    const top = wallOf(draw({ tiltDegrees: 60, verticalReference: 'top', baseOffset: 3000 }));
    expect(top.baseOffset).toBeCloseTo(3000 - 3000 * 0.5, 9);
  });

  it('updates: tilt, vertical again with 0, planeNormal; refuses hosts with openings and justification', () => {
    const doc = draw();
    const tilted = apply(doc, 'update_wall', { wallId: 'wall-1', tiltDegrees: 20 });
    expect(wallOf(tilted).tilt).toBe(20);
    expect(wallOf(apply(tilted, 'update_wall', { wallId: 'wall-1', tiltDegrees: 0 })).tilt).toBeUndefined();
    expect(wallOf(apply(doc, 'update_wall', { wallId: 'wall-1', planeNormal: [0, -1, 1] })).tilt).toBeCloseTo(45, 9);
    const withDoor = apply(doc, 'add_door', { wallId: 'wall-1', offset: 1000 });
    expectNoOp(execute(withDoor, 'update_wall', { wallId: 'wall-1', tiltDegrees: 20 }), withDoor, 'hosts no doors');
    const justified = draw({ justification: 'left' });
    expectNoOp(execute(justified, 'update_wall', { wallId: 'wall-1', tiltDegrees: 20 }), justified, 'no left / right justification');
    expectNoOp(execute(doc, 'update_wall', { wallId: 'wall-1', tiltDegrees: 90 }), doc, 'within');
    expectNoOp(execute(doc, 'update_wall', { wallId: 'wall-1', tiltDegrees: 10, planeNormal: [0, 0, 1] }), doc, 'not both');
    expectNoOp(execute(doc, 'update_wall', { wallId: 'wall-1', planeNormal: [1, 0, 0] }), doc, 'perpendicular');
    expectPure(doc, () => execute(doc, 'update_wall', { wallId: 'wall-1', tiltDegrees: 20 }));
  });

  it('draw_walls refuses tilt with justification, with both inputs, planeNormal on a chain, out of range; a tilted wall hosts no doors', () => {
    const doc = mm();
    const points = [
      [0, 0],
      [6000, 0],
    ];
    expectNoOp(execute(doc, 'draw_walls', { points, tiltDegrees: 20, justification: 'left' }), doc, 'no left / right justification');
    expectNoOp(execute(doc, 'draw_walls', { points, tiltDegrees: 20, planeNormal: [0, 0, 1] }), doc, 'not both');
    expectNoOp(
      execute(doc, 'draw_walls', {
        points: [
          [0, 0],
          [1, 0],
          [1, 1],
        ],
        planeNormal: [0, -1, 1],
      }),
      doc,
      'exactly two points',
    );
    expectNoOp(execute(doc, 'draw_walls', { points, tiltDegrees: 85 }), doc, 'within');
    const tilted = draw({ tiltDegrees: 20 });
    expectNoOp(execute(tilted, 'add_door', { wallId: 'wall-1', offset: 1000 }), tilted, 'inclined sketch plane');
  });

  it('tilted walls take square-cut ends (no join adjustments) and survive save / load; load validation bounds tilt and reference', () => {
    const doc = draw({ tiltDegrees: 20 }, [
      [0, 0],
      [6000, 0],
      [6000, 4000],
    ]);
    expect(wallOf(doc, 'wall-2').tilt).toBe(20);
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(wallOf(loaded)).toEqual(wallOf(doc));
    expect(buildingErrors(doc.building)).toEqual([]);
    const bad = rawBuilding(doc);
    bad.elements['wall-1']!['tilt'] = 95;
    expect(buildingErrors(bad)[0]).toMatch(/tilt must be/);
    bad.elements['wall-1']!['tilt'] = 0;
    expect(buildingErrors(bad)[0]).toMatch(/tilt must be/);
    bad.elements['wall-1']!['tilt'] = 10;
    bad.elements['wall-1']!['verticalReference'] = 'bottom';
    expect(buildingErrors(bad)[0]).toMatch(/verticalReference must be middle or top/);
  });
});

describe('mirror about the path', () => {
  const LAYERS = [
    { material: 'brick', thickness: 100, function: 'finish' },
    { material: 'concrete', thickness: 300, function: 'structure' },
  ];
  it('reverses the layers and moves a left wall to the right face keeping the placement line', () => {
    const doc = apply(draw({ justification: 'left' }), 'set_wall_layers', { wallIds: ['wall-1'], layers: LAYERS });
    const mirrored = execute(doc, 'update_wall', { wallId: 'wall-1', mirror: true });
    expect(wallOf(mirrored.document)).toMatchObject({ justification: 'right', start: [0, 200], end: [6000, 200] });
    expect(wallOf(mirrored.document).layers?.map((layer) => layer.material)).toEqual(['concrete', 'brick']);
    const back = apply(mirrored.document, 'update_wall', { wallId: 'wall-1', mirror: true });
    expect(wallOf(back)).toEqual(wallOf(doc));
  });

  it('a centred layered wall only reverses its layers; mirror alone on a plain centred wall is refused', () => {
    const layered = apply(draw(), 'set_wall_layers', { wallIds: ['wall-1'], layers: LAYERS });
    const flipped = apply(layered, 'update_wall', { wallId: 'wall-1', mirror: true });
    expect(wallOf(flipped).layers?.[0]?.material).toBe('concrete');
    expect(wallOf(flipped).start).toEqual([0, 0]);
    const plain = draw();
    expectNoOp(execute(plain, 'update_wall', { wallId: 'wall-1', mirror: true }), plain, 'mirror needs');
    expectPure(layered, () => execute(layered, 'update_wall', { wallId: 'wall-1', mirror: true }));
  });

  it('IFC layer set follows the reversed order', () => {
    const doc = apply(apply(draw(), 'set_wall_layers', { wallIds: ['wall-1'], layers: LAYERS }), 'update_wall', {
      wallId: 'wall-1',
      mirror: true,
    });
    const ifc = (execute(doc, 'export_ifc', {}).data as IfcExport).ifc;
    expect([...ifc.matchAll(/IFCMATERIALLAYER\(#\d+,[\d.]+,\$,'([^']+)'/g)].map((m) => m[1])).toEqual(['concrete', 'brick']);
  });
});

describe('split_wall', () => {
  const door = (doc: CadDocument): OpeningElement => doc.building?.elements['door-1'] as OpeningElement;

  it('cuts a wall in two at a distance: the first part keeps the id, the copy keeps section, build-up, placement and tilt', () => {
    const base = apply(draw({ justification: 'left', verticalReference: 'top', baseOffset: 3000 }), 'set_wall_layers', {
      wallIds: ['wall-1'],
      layers: [{ material: 'concrete', thickness: 250, function: 'structure' }],
    });
    const result = execute(base, 'split_wall', { wallId: 'wall-1', at: 2000 });
    expect(wallOf(result.document)).toMatchObject({ start: [0, -125], end: [2000, -125] });
    expect(wallOf(result.document, 'wall-2')).toMatchObject({
      start: [2000, -125],
      end: [6000, -125],
      thickness: 250,
      justification: 'left',
      verticalReference: 'top',
    });
    expect(wallOf(result.document, 'wall-2').layers).toEqual(wallOf(base).layers);
    expect(result.affected.slice(0, 2)).toEqual(['wall-1', 'wall-2']);
    expect(result.summary).toContain('Split wall W1 (wall-1) at 2000 mm');
    expect(result.data).toMatchObject({ wallIds: ['wall-1', 'wall-2'], point: [2000, -125] });
    const lines = (execute(result.document, 'quantity_takeoff', {}).data as { lines: TakeoffLine[] }).lines;
    const before = (execute(base, 'quantity_takeoff', {}).data as { lines: TakeoffLine[] }).lines;
    expect(lines.find((line) => line.key === 'wall.concrete.m3')?.quantity).toBeCloseTo(
      before.find((line) => line.key === 'wall.concrete.m3')?.quantity as number,
      6,
    );
    expect(buildingErrors(result.document.building)).toEqual([]);
    expectPure(base, () => execute(base, 'split_wall', { wallId: 'wall-1', at: 2000 }));
  });

  it('moves the openings beyond the split to the new wall with their offset re-measured; keeps those before it', () => {
    let doc = draw();
    doc = apply(doc, 'add_door', { wallId: 'wall-1', offset: 1000 });
    doc = apply(doc, 'add_window', { wallId: 'wall-1', offset: 4500 });
    const split = apply(doc, 'split_wall', { wallId: 'wall-1', at: 3000 });
    expect(door(split)).toMatchObject({ hostId: 'wall-1', offset: 1000 });
    expect(split.building?.elements['window-1']).toMatchObject({ hostId: 'wall-2', offset: 1500 });
    const crossing = apply(doc, 'add_window', { wallId: 'wall-1', offset: 3000, width: 800 });
    expectNoOp(execute(crossing, 'split_wall', { wallId: 'wall-1', at: 3100 }), crossing, 'crosses the split point');
  });

  it('refuses unknown / curved walls and splits outside the wall', () => {
    const doc = draw();
    expectNoOp(execute(doc, 'split_wall', { wallId: 'wall-9', at: 1 }), doc, 'no straight wall');
    for (const at of [0, 6000, -5, 7000]) expectNoOp(execute(doc, 'split_wall', { wallId: 'wall-1', at }), doc, 'strictly between');
    const curved = apply(mm(), 'add_curved_wall', { start: [0, 0], through: [1000, 500], end: [2000, 0] });
    expectNoOp(execute(curved, 'split_wall', { wallId: 'curvedWall-1', at: 100 }), curved, 'no straight wall');
  });
});
