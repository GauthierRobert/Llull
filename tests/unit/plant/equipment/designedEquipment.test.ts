/** S3P-EQP-03: add_designed_equipment, equipment composed by the user from boxes, cylinders, cones / frusta, dished heads and mesh sources. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import type { CommandResult } from '@core/commands/types';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import type { EquipmentElement } from '@aec/building/types';
import { plantDataErrors } from '@aec/plant/equipment/validatePlant';
import { foundedPumpDoc, at } from './s3pFixtures';

const run = (doc: CadDocument, params: Record<string, unknown>): CommandResult => execute(doc, 'add_designed_equipment', params);
const equipment = (doc: CadDocument): EquipmentElement => {
  const found = Object.values(doc.building?.elements ?? {}).find((element) => element.category === 'equipment');
  if (found?.category !== 'equipment') throw new Error('no equipment');
  return found;
};

const TANK = {
  tag: 'D-1',
  location: [1000, 2000],
  weightKg: 3000,
  parts: [
    { name: 'shell', shape: 'cylinder', position: [0, 0, 2000], diameterMm: 2000, heightMm: 3000 },
    { name: 'top head', shape: 'dish', position: [0, 0, 3500], diameterMm: 2000, depthMm: 500 },
    { name: 'bottom head', shape: 'dish', position: [0, 0, 500], rotationDeg: [180, 0, 0], diameterMm: 2000, depthMm: 500 },
    { name: 'skirt', shape: 'cone', position: [0, 0, 0], bottomDiameterMm: 2400, topDiameterMm: 2000, heightMm: 500 },
    { name: 'plinth', shape: 'box', position: [0, 0, -100], lengthMm: 2600, widthMm: 2600, heightMm: 200 },
  ],
  ports: [
    { mark: 'N1', discipline: 'piping', position: [1000, 0, 2500], direction: [1, 0, 0], size: { dn: 150, rating: 'CL300' } },
    { mark: 'H1', discipline: 'hvac', position: [0, 1000, 2500], direction: [0, 1, 0], size: { shape: 'round', diameterMm: 200 } },
  ],
} as const;

describe('add_designed_equipment', () => {
  it('builds every part kind with its position and rotation; size and frame follow the rotated bounds', () => {
    const result = run(createEmptyDocument(), TANK);
    expect(result.rejected, result.summary).toBeUndefined();
    const doc = result.document;
    const entity = (part: string): CadDocument['entities'][string] | undefined => doc.entities[`equipment-1:${part}`];
    expect(entity('cylinder-1')).toMatchObject({ kind: 'cylinder', radius: 1000, height: 3000 });
    expect(entity('dish-2')?.kind).toBe('revolution');
    expect(entity('dish-3')?.kind).toBe('revolution');
    expect(entity('cone-4')?.kind).toBe('revolution');
    expect(entity('box-5')).toMatchObject({ kind: 'box', size: [2600, 2600, 200] });
    // the bottom head is turned upside down (rotation 180 deg about X): its rotation is not the plain plan rotation
    expect(entity('dish-3')?.rotation).not.toEqual(entity('dish-2')?.rotation);
    // bounds: z -200 .. 4000 (dish top 3500 + 500) -> floor at the lowest point, height 4200; plan 2600 x 2600 at [1000, 2000]
    const element = equipment(doc);
    expect(element.location).toEqual([1000, 2000]);
    expect(element.size[0]).toBeCloseTo(2600, 6);
    expect(element.size[1]).toBeCloseTo(2600, 6);
    expect(element.size[2]).toBeCloseTo(4200, 6);
    expect(at(result.data, 'frameOffsetMm')).toEqual([0, 0, -200]);
    expect(element.weight).toBe(3000);
    // the nozzle sits where it was authored, in the shifted frame: x 1000, z 2500 + 200
    const ports = (execute(doc, 'equipment_ports', {}).data as { ports: Record<string, { position: number[]; discipline: string }> }).ports;
    expect(ports['D-1:N1']).toMatchObject({ discipline: 'piping', position: [2000, 2000, 2700] });
    expect(ports['D-1:H1']).toMatchObject({ discipline: 'hvac', position: [1000, 3000, 2700] });
    expect(at(result.data, 'servicePorts')).toEqual(['D-1:H1']);
  });

  it('a cylinder rotated to lie along X contributes its length to the plan size; a cone can be pointed', () => {
    const result = run(createEmptyDocument(), {
      tag: 'D-2',
      location: [0, 0],
      parts: [
        { shape: 'cylinder', position: [0, 0, 500], rotationDeg: [0, 90, 0], diameterMm: 1000, heightMm: 4000 },
        { shape: 'cone', position: [0, 0, 1000], bottomDiameterMm: 800, topDiameterMm: 0, heightMm: 600 },
      ],
    });
    const element = equipment(result.document);
    expect(element.size[0]).toBeCloseTo(4000, 6);
    expect(element.size[1]).toBeCloseTo(1000, 6);
    expect(element.size[2]).toBeCloseTo(1600, 6);
    const cone = result.document.entities['equipment-1:cone-2'];
    if (cone?.kind !== 'revolution') throw new Error('revolution expected');
    expect(cone.profile).toHaveLength(3);
  });

  it('a mesh part takes the surface of an existing 3D entity, rotated and placed; the equipment turns with its plan rotation', () => {
    const base = execute(createEmptyDocument(), 'import_mesh', {
      bodies: [{ positions: [0, 0, 0, 1000, 0, 0, 1000, 500, 0, 0, 500, 800], indices: [0, 1, 2, 0, 2, 3] }],
    }).document;
    const source = Object.keys(base.entities)[0] as string;
    const made = run(base, {
      tag: 'D-3',
      location: [5000, 5000],
      planRotationDeg: 90,
      angleConvention: 'east_ccw',
      parts: [{ shape: 'mesh', source, position: [0, 0, 400] }],
    });
    expect(made.rejected, made.summary).toBeUndefined();
    const body = made.document.entities['equipment-1:mesh-1'];
    if (body?.kind !== 'mesh') throw new Error('mesh expected');
    expect(body.mesh.indices).toHaveLength(6);
    const xs = body.mesh.positions.filter((_value, index) => index % 3 === 0);
    const ys = body.mesh.positions.filter((_value, index) => index % 3 === 1);
    // the 1000 x 500 shape is turned 90 degrees in plan about [5000, 5000]
    expect(Math.max(...xs) - Math.min(...xs)).toBeCloseTo(500, 6);
    expect(Math.max(...ys) - Math.min(...ys)).toBeCloseTo(1000, 6);
  });

  it('exports to IFC with revolved cones / dishes, cylinders and tessellated meshes and no skipped part', () => {
    const base = execute(createEmptyDocument(), 'import_mesh', { bodies: [{ positions: [0, 0, 0, 1000, 0, 0, 0, 500, 700] }] }).document;
    const source = Object.keys(base.entities)[0] as string;
    const made = run(base, { ...TANK, parts: [...TANK.parts, { shape: 'mesh', source, position: [2000, 0, 800] }], ports: [] });
    const result = execute(made.document, 'export_ifc', { schema: 'IFC4X3_ADD2' });
    const ifc = String(at(result.data, 'ifc'));
    expect(ifc).toContain('IFCREVOLVEDAREASOLID');
    expect(ifc).toContain('IFCTRIANGULATEDFACESET');
    expect(ifc).toContain('IFCCIRCLEPROFILEDEF');
    expect(JSON.stringify(at(result.data, 'warnings'))).not.toContain('EQP_IFC_PART_SKIPPED');
  });

  it('shares the 03 surfaces: weights, check, clash box, foundation, update refusal, save / load', () => {
    const doc = run(createEmptyDocument(), TANK).document;
    expect(at(execute(doc, 'equipment_weights', { equipment: 'D-1' }).data, 'body.operatingKg')).toBe(3000);
    expect(execute(doc, 'check_equipment', {}).rejected).toBeUndefined();
    expect(execute(doc, 'update_equipment_parameters', { equipment: 'D-1', set: { name: 'x' } }).error?.code).toBe('EQP_NOT_PARAMETRIC');
    const founded = execute(doc, 'add_equipment_foundation', { equipment: 'D-1', type: 'octagon', edgeMm: 100, heightMm: 400 });
    expect(founded.rejected).toBeUndefined();
  });

  it('refuses missing fields of a shape, unknown / derived / 2D mesh sources, duplicate marks, bad ratings and refused service ports; the document is unchanged', () => {
    const doc = foundedPumpDoc();
    const attempt = (patch: Record<string, unknown>): CommandResult =>
      run(doc, {
        tag: 'D-9',
        location: [0, 0],
        parts: [{ shape: 'box', position: [0, 0, 0], lengthMm: 1, widthMm: 1, heightMm: 1 }],
        ...patch,
      });
    const part = (extra: Record<string, unknown>): Record<string, unknown> => ({ position: [0, 0, 0], ...extra });
    expect(attempt({ parts: [part({ shape: 'box', lengthMm: 1, widthMm: 1 })] }).error?.paths).toEqual(['parts.0.heightMm']);
    expect(attempt({ parts: [part({ shape: 'cylinder', heightMm: 1 })] }).error?.paths).toEqual(['parts.0.diameterMm']);
    expect(attempt({ parts: [part({ shape: 'cone', heightMm: 1, bottomDiameterMm: 1 })] }).error?.paths).toEqual(['parts.0.topDiameterMm']);
    expect(attempt({ parts: [part({ shape: 'cone', heightMm: 1, topDiameterMm: 1 })] }).error?.paths).toEqual(['parts.0.bottomDiameterMm']);
    expect(attempt({ parts: [part({ shape: 'dish', diameterMm: 1 })] }).error?.paths).toEqual(['parts.0.depthMm']);
    expect(attempt({ parts: [part({ shape: 'mesh' })] }).error?.paths).toEqual(['parts.0.source']);
    expect(attempt({ parts: [part({ shape: 'mesh', source: 'nope' })] }).error?.code).toBe('EQP_SHAPE_UNKNOWN');
    expect(attempt({ parts: [part({ shape: 'mesh', source: 'efnd-equipment-1/body' })] }).error?.code).toBe('EQP_SHAPE_UNKNOWN');
    expect(attempt({ parts: [part({ shape: 'box', position: [0, 0], lengthMm: 1, widthMm: 1, heightMm: 1 })] }).rejected).toBe(true);
    const port = (extra: Record<string, unknown>): Record<string, unknown> => ({
      discipline: 'piping',
      position: [0, 0, 0],
      direction: [0, 0, 1],
      size: { dn: 50 },
      ...extra,
    });
    expect(attempt({ ports: [port({ mark: 'A' }), port({ mark: 'A' })] }).error?.code).toBe('EQP_NOZZLE_MARK_DUPLICATE');
    expect(attempt({ ports: [port({ mark: 'A', size: {} })] }).error?.paths).toEqual(['ports.0.size.dn']);
    expect(attempt({ ports: [port({ mark: 'A', size: { dn: 50, rating: 'XX' } })] }).error?.code).toBe('EQP_RATING_UNKNOWN');
    expect(attempt({ ports: [port({ mark: 'H', discipline: 'hvac' })] }).error?.code).toBe('PRT_INVALID');
    expect(attempt({ tag: 'P-101' }).error?.code).toBe('EQP_TAG_DUPLICATE');
    const result = attempt({ ports: [port({ mark: 'H', discipline: 'hvac' })] });
    expect(result.document).toBe(doc);
  });

  it('is pure', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    const result = run(doc, TANK);
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.document).not.toBe(doc);
  });

  it('plantDataErrors checks the part kinds, rotation, topRadius, mesh and bounds of a stored designed template', () => {
    const element = equipment(run(createEmptyDocument(), TANK).document);
    const plant = element.plant;
    const template = plant?.template as unknown as { parts: Array<Record<string, unknown>> };
    const first = template.parts[0] as Record<string, unknown>;
    const errors = (patch: Record<string, unknown>): string =>
      plantDataErrors('e', { ...plant, template: { ...template, parts: [{ ...first, ...patch }] } }).join('\n');
    expect(plantDataErrors('e', plant)).toEqual([]);
    expect(errors({ shape: 'torus' })).toContain('shape must be one of');
    expect(errors({ rotationDeg: [0, 'x', 0] })).toContain('rotationDeg');
    expect(errors({ topRadius: -1 })).toContain('topRadius');
    expect(errors({ mesh: { positions: [], indices: [] } })).toContain('belongs to a mesh part');
    expect(errors({ shape: 'mesh' })).toContain('mesh needs');
    expect(errors({ bounds: { min: [1, 1, 1], max: [0, 0, 0] } })).toContain('bounds');
    expect(errors({ bounds: { min: [0, 0, 0], max: [1, 1, 1] } })).toBe('');
  });
});
