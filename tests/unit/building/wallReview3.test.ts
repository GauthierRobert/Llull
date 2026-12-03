/** Round 3 review of the wall planes (S3P-STR-07): tilted walls in clash, plan, hosts and obstacles; load validation; baseOffset meaning; mirror; IFC bounds of U / C / L profiles. */
import { describe, expect, it } from 'vitest';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { buildingErrors } from '@aec/building/validate';
import { wallPrimitives } from '@aec/building/drawings/planArchitectural';
import { collectHosts } from '@aec/systems/penetrations/hosts';
import { obstacleOf } from '@aec/plant/structures/ladder/ladderClearance';
import type { WallElement } from '@aec/building/types';
import { readStep } from '@lib/stepRead';
import { modelBoundsM } from '@aec/building/exchange/ifcS3dBounds';
import { apply } from '../../helpers/commandAssertions';
import { expectNoOp } from '../../helpers/expectNoOp';
import { rawBuilding } from './elementEdits';

const mm = (): CadDocument => apply(createEmptyDocument(), 'set_units', { units: 'mm' });
const wallOf = (doc: CadDocument, id = 'wall-1'): WallElement => doc.building?.elements[id] as WallElement;
const level = (): CadDocument => apply(mm(), 'add_level', { name: 'G', elevation: 0, height: 3000, makeActive: true });
const draw = (extra: Record<string, unknown> = {}, base: CadDocument = level()): CadDocument =>
  apply(base, 'draw_walls', {
    points: [
      [0, 0],
      [6000, 0],
    ],
    thickness: 200,
    height: 3000,
    ...extra,
  });

describe('tilted walls in clash, plan, hosts and obstacles', () => {
  it('check_clashes sees the leaning body: a box under the lean clashes with the tilted wall but not with the vertical one', () => {
    const clashes = (tilt: number | undefined): string => {
      const doc = execute(draw(tilt === undefined ? {} : { tiltDegrees: tilt }), 'add_equipment', {
        name: 'probe',
        location: [3000, 900],
        size: [400, 400, 3000],
      } as never).document;
      return execute(doc, 'check_clashes', {} as never).summary;
    };
    expect(clashes(30)).toContain('1 hard clash(es)');
    expect(clashes(undefined)).toContain('0 hard clash(es)');
  });

  it('the plan cut is the footprint at the cut height: shifted by the lean, hidden outline above the rise', () => {
    const doc = draw({ tiltDegrees: 30 });
    const wall = wallOf(doc);
    const cut = wallPrimitives(doc.building!, wall, 1500)[0] as unknown as { style: string; points: Array<[number, number]> };
    const ys = cut.points.map((point) => point[1]);
    expect(cut.style).toBe('cut');
    expect(Math.min(...ys)).toBeCloseTo(1500 * Math.tan(Math.PI / 6) - 100 / Math.cos(Math.PI / 6), 6);
    expect(Math.max(...ys)).toBeCloseTo(1500 * Math.tan(Math.PI / 6) + 100 / Math.cos(Math.PI / 6), 6);
    expect((wallPrimitives(doc.building!, wall, 2700)[0] as unknown as { style: string }).style).toBe('hidden');
    const vertical = wallPrimitives(draw().building!, wallOf(draw()), 1500)[0] as unknown as { style: string };
    expect(vertical.style).toBe('cut');
  });

  it('penetration hosts and the ladder / edge obstacles use the rise and the leaning box', () => {
    const doc = draw({ tiltDegrees: 30 });
    const host = collectHosts(doc).find((candidate) => candidate.id === 'wall-1');
    expect(host?.box?.axes[2][2]).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    expect(host?.box?.axes[2][1]).toBeCloseTo(Math.sin(Math.PI / 6), 9);
    expect(host?.box?.half[2]).toBe(1500);
    const obstacle = obstacleOf(doc, doc.building!, wallOf(doc));
    expect(obstacle?.zMax).toBeCloseTo(3000 * Math.cos(Math.PI / 6), 9);
    const ring = obstacle?.ring ?? [];
    expect(Math.max(...ring.map((point) => Math.abs(point[1])))).toBeGreaterThan(1400);
  });
});

describe('load validation of a tilted wall', () => {
  it('refuses tilt with a justification and tilt with hosted openings, as the commands do', () => {
    const doc = draw({ tiltDegrees: 20 });
    expect(buildingErrors(doc.building)).toEqual([]);
    const justified = rawBuilding(doc);
    (justified.elements['wall-1'] as Record<string, unknown>)['justification'] = 'left';
    expect(buildingErrors(justified).join()).toMatch(/tilted wall has no left \/ right justification/);
    const withDoor = rawBuilding(apply(draw(), 'add_door', { wallId: 'wall-1', offset: 1000 }));
    (withDoor.elements['wall-1'] as Record<string, unknown>)['tilt'] = 20;
    expect(buildingErrors(withDoor).join()).toMatch(/tilted wall hosts no doors or windows/);
  });
});

describe('baseOffset, planeNormal and mirror on tilted walls', () => {
  it('update_wall baseOffset names the placement elevation like draw_walls: with a top reference it is the top, not the bottom', () => {
    const doc = draw({ verticalReference: 'top', baseOffset: 3000 });
    expect(wallOf(doc).baseOffset).toBe(0);
    const moved = apply(doc, 'update_wall', { wallId: 'wall-1', baseOffset: 4000 });
    expect(wallOf(moved).baseOffset).toBe(1000);
    const plain = apply(draw(), 'update_wall', { wallId: 'wall-1', baseOffset: 500 });
    expect(wallOf(plain).baseOffset).toBe(500);
  });

  it('planeNormal is checked against the NEW start / end of the same update', () => {
    const doc = draw();
    const normal = [0, -Math.cos(Math.PI / 6), Math.sin(Math.PI / 6)];
    expectNoOp(execute(doc, 'update_wall', { wallId: 'wall-1', planeNormal: normal, start: [0, 0], end: [0, 6000] }), doc, 'perpendicular');
    const turned = apply(doc, 'update_wall', {
      wallId: 'wall-1',
      planeNormal: [Math.cos(Math.PI / 6), 0, Math.sin(Math.PI / 6)],
      start: [0, 0],
      end: [0, 6000],
    });
    expect(wallOf(turned).tilt).toBeCloseTo(30, 9);
  });

  it('mirror of a tilted layered wall negates the tilt (the wall leans to the other side of its path)', () => {
    const layered = apply(draw({ tiltDegrees: 20 }), 'set_wall_layers', {
      wallIds: ['wall-1'],
      layers: [
        { material: 'brick', thickness: 100 },
        { material: 'wool', thickness: 100, function: 'insulation' },
      ],
    });
    const mirrored = apply(layered, 'update_wall', { wallId: 'wall-1', mirror: true });
    expect(wallOf(mirrored).tilt).toBe(-20);
    expect(wallOf(mirrored).layers?.map((layer) => layer.material)).toEqual(['wool', 'brick']);
    expect(wallOf(apply(mirrored, 'update_wall', { wallId: 'wall-1', mirror: true }))).toEqual(wallOf(layered));
  });

  it('repeated updates of an inclined middle-reference wall do not drift', () => {
    let doc = draw({ height: 2999.7, baseOffset: 1000.1, verticalReference: 'middle', tiltDegrees: 17 });
    const start = wallOf(doc).baseOffset;
    for (let index = 0; index < 6; index++)
      doc = apply(doc, 'update_wall', { wallId: 'wall-1', material: index % 2 === 0 ? 'brick' : 'concrete' });
    expect(wallOf(doc).baseOffset).toBeCloseTo(start, 9);
  });
});

describe('Smart 3D IFC bounds of U / C / L profiles', () => {
  const GUID = '0123456789012345678901';
  const box = (profile: string): { min: readonly number[]; max: readonly number[] } | null => {
    const records = [
      'IFCCARTESIANPOINT((0.,0.,0.))',
      'IFCDIRECTION((0.,0.,1.))',
      'IFCAXIS2PLACEMENT3D(#1,#2,$)',
      'IFCLOCALPLACEMENT($,#3)',
      'IFCCARTESIANPOINT((0.,0.))',
      'IFCAXIS2PLACEMENT2D(#5,$)',
      profile,
      'IFCEXTRUDEDAREASOLID(#7,#3,#2,1000.)',
      "IFCSHAPEREPRESENTATION($,'Body','SweptSolid',(#8))",
      'IFCPRODUCTDEFINITIONSHAPE($,$,(#9))',
      `IFCBUILDINGELEMENTPROXY('${GUID}',$,'P',$,$,#4,#10,$,.ELEMENT.)`,
    ];
    const text = [
      'ISO-10303-21;',
      'HEADER;',
      "FILE_SCHEMA(('IFC4'));",
      'ENDSEC;',
      'DATA;',
      ...records.map((record, index) => `#${index + 1}=${record};`),
      'ENDSEC;',
      'END-ISO-10303-21;',
      '',
    ].join('\n');
    return modelBoundsM(readStep(text));
  };

  it('IfcUShapeProfileDef / IfcCShapeProfileDef / IfcLShapeProfileDef list Depth then FlangeWidth: x is the width, y the depth (independent expected boxes in metres)', () => {
    const u = box('IFCUSHAPEPROFILEDEF(.AREA.,$,#6,200.,75.,8.5,11.,$,$,$)');
    expect(u?.max[0]).toBeCloseTo(0.0375, 9);
    expect(u?.max[1]).toBeCloseTo(0.1, 9);
    const c = box('IFCCSHAPEPROFILEDEF(.AREA.,$,#6,150.,50.,2.5,20.,$)');
    expect(c?.max[0]).toBeCloseTo(0.025, 9);
    expect(c?.max[1]).toBeCloseTo(0.075, 9);
    const l = box('IFCLSHAPEPROFILEDEF(.AREA.,$,#6,120.,80.,10.,$,$,$)');
    expect(l?.max[0]).toBeCloseTo(0.04, 9);
    expect(l?.max[1]).toBeCloseTo(0.06, 9);
    const i = box('IFCISHAPEPROFILEDEF(.AREA.,$,#6,300.,600.,10.,10.,$,$,$)');
    expect(i?.max[0]).toBeCloseTo(0.15, 9);
    expect(i?.max[1]).toBeCloseTo(0.3, 9);
  });
});
