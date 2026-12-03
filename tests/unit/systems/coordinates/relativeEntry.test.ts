/** Target-relative point entry: { relativeTo, offset } for frame-aware commands (FR-S3P-25, S3P-CRD-06). */
import { describe, expect, it } from 'vitest';
import { execute, getCommand } from '@core/commands/registry';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { RELATIVE_ENTRY_COMMANDS, resolvePoint, resolvePointList } from '@aec/systems/coordinates/relativeEntry';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import type { SpaceRow } from '../spaces/fixtures';
import { pumpParams } from '../../plant/equipment/equipmentFixtures';

function scene(): CadDocument {
  let doc = apply(createEmptyDocument(), 'add_equipment', {
    name: 'Pump',
    mark: 'P-201',
    location: [2000, 2000],
    size: [1000, 600, 800],
    weight: 1,
  });
  doc = apply(doc, 'define_coordinate_system', { name: 'S90', origin: [0, 0, 0], rotationDegCcw: 90 });
  doc = apply(doc, 'add_radial_grid', { name: 'TANKS', centre: [1000, 0], anglesDeg: [0, 90], radiiMm: [500], labels: ['A', 'B'] });
  return doc;
}

const locationOf = (doc: CadDocument, mark: string): number[] => {
  const element = Object.values(getBuilding(doc).elements).find((candidate) => candidate.mark === mark);
  return [...(element as unknown as { location: number[] }).location];
};

describe('relativeTo entry', () => {
  it('places equipment relative to another object (world axes) and to a grid intersection', () => {
    const doc = scene();
    const next = apply(doc, 'add_pump', {
      ...pumpParams,
      tag: 'P-202',
      location: { relativeTo: { object: 'P-201' }, offset: [3000, 0] },
    } as never);
    const centre = locationOf(doc, 'P-201');
    expect(locationOf(next, 'P-202')[0]).toBeCloseTo((centre[0] as number) + 3000);
    const byGrid = apply(doc, 'add_pump', {
      ...pumpParams,
      tag: 'P-203',
      location: { relativeTo: { gridPoint: { grid: 'TANKS', angleLabel: 'B', radiusMm: 500 } }, offset: [10, 20] },
    } as never);
    expect(locationOf(byGrid, 'P-203')).toEqual([1010, 520]);
  });

  it('reads the offset along the axes of the input frame', () => {
    const doc = scene();
    const next = apply(doc, 'add_pump', {
      ...pumpParams,
      tag: 'P-202',
      frame: 'S90',
      location: { relativeTo: { object: 'P-201' }, offset: [1000, 0] },
    } as never);
    const [x, y] = locationOf(doc, 'P-201') as [number, number];
    expect(locationOf(next, 'P-202')[0]).toBeCloseTo(x);
    expect(locationOf(next, 'P-202')[1]).toBeCloseTo(y + 1000);
  });

  it('spaces take relative corners, "previous" chains and a port anchor', () => {
    const doc = scene();
    const space = data<{ space: SpaceRow }>(doc, 'define_space', {
      name: 'A',
      kind: 'area',
      box: {
        min: { relativeTo: { gridPoint: { grid: 'TANKS', angleDeg: 0, radiusMm: 500 } }, offset: [0, 0, 0] },
        max: { relativeTo: { previous: true }, offset: [100, 200, 300] },
      },
    }).space;
    expect(space.min).toEqual([1500, 0, 0]);
    expect(space.max).toEqual([1600, 200, 300]);
    const path = data<{ space: SpaceRow }>(doc, 'define_space_along_path', {
      name: 'ESC',
      kind: 'escape',
      polyline: [[0, 0], { relativeTo: { previous: true }, offset: [1000, 0] }],
      width: 200,
      zMin: 0,
      zMax: 100,
    }).space;
    expect(path.max[0]).toBe(1100);
    const radial = apply(doc, 'add_radial_grid', {
      name: 'R2',
      centre: { relativeTo: { object: 'P-201' }, offset: [0, 0] },
      anglesDeg: [0],
      radiiMm: [1],
    });
    expect(Object.values(getCoordinates(radial).grids).find((grid) => grid.name === 'R2')?.centre[0]).toBeCloseTo(
      locationOf(doc, 'P-201')[0] as number,
    );
  });

  it('refuses unresolvable targets and keeps the document', () => {
    const doc = scene();
    const bad = { name: 'A', kind: 'area' };
    expectRefusal(
      doc,
      'define_space',
      { ...bad, box: { min: { relativeTo: { object: 'NOPE' } }, max: [1, 1, 1] } },
      'SPC_RELATIVE_INVALID',
    );
    expectRefusal(
      doc,
      'define_space',
      { ...bad, box: { min: { relativeTo: { previous: true } }, max: [1, 1, 1] } },
      'SPC_RELATIVE_INVALID',
    );
    expectRefusal(doc, 'define_space', { ...bad, box: { min: { relativeTo: {} }, max: [1, 1, 1] } }, 'SPC_RELATIVE_INVALID');
    expectRefusal(
      doc,
      'define_space',
      { ...bad, box: { min: { relativeTo: { port: 'P-201:ZZ' } }, max: [1, 1, 1] } },
      'SPC_RELATIVE_INVALID',
    );
    expectRefusal(
      doc,
      'add_radial_grid',
      { name: 'X', centre: { relativeTo: { object: 'NOPE' } }, anglesDeg: [0], radiiMm: [1] },
      'CRD_RELATIVE_INVALID',
    );
    const pump = execute(doc, 'add_pump', { ...pumpParams, tag: 'P-9', location: { relativeTo: { object: 'NOPE' } } } as never);
    expect(pump.affected).toEqual([]);
    expect(pump.summary).toContain('NOPE');
    const before = JSON.stringify(doc);
    execute(doc, 'define_space', { ...bad, box: { min: { relativeTo: { object: 'P-201' } }, max: [1e5, 1e5, 1e5] } });
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('resolvers pass typed points through, refuse alignment frames and unknown frames', () => {
    const doc = apply(scene(), 'define_alignment_frame', {
      name: 'AL',
      start: [0, 0],
      azimuthDeg: 90,
      segments: [{ kind: 'line', length: 1000 }],
    });
    expect(resolvePointList(doc, undefined, [[1, 2, 3]])).toEqual({ points: [[1, 2, 3]] });
    expect(resolvePoint(doc, 'AL', { relativeTo: { object: 'P-201' }, offset: [0, 0] })).toHaveProperty('error');
    expect(resolvePoint(doc, 'NOFRAME', { relativeTo: { object: 'P-201' } })).toHaveProperty('error');
    expect(resolvePoint(doc, 'world', { relativeTo: { object: 'P-201' }, offset: [1, 1, 1] }, 3)).toHaveProperty('point');
  });

  it('every listed command accepts relativeTo in its tool schema and says how', () => {
    for (const name of RELATIVE_ENTRY_COMMANDS) {
      const command = getCommand(name);
      expect(command, name).toBeDefined();
      const schema = JSON.stringify(command?.paramsSchema);
      expect(schema, name).toContain('relativeTo');
      expect(schema, name).toContain('offset');
      expect(schema.toLowerCase(), name).toMatch(/relative/);
    }
  });
});
