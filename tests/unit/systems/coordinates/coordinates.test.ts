/** Coordinate systems, frame conversion, elevation planes and radial grids (VC-S3P-22, FR-S3P-25, 26, TR-S3P-09). */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { createEmptyDocument } from '@core/model/types';
import { toLocal, toWorld } from '@aec/systems/coordinates/frame';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { coordinatesErrors } from '@aec/systems/coordinates/validate';
import { apply, data, expectRefusal } from '../../../helpers/commandAssertions';
import { equipmentScene } from '../spaces/fixtures';

const CLOSED_FORMS = JSON.parse(
  readFileSync(path.resolve(__dirname, '../../../../docs/plant/12-smart3d-parity/validation/data/expected_closed_forms.json'), 'utf8'),
) as {
  geometry: {
    'VC-S3P-22': {
      origin: [number, number, number];
      rotationDegCcw: number;
      global: [number, number, number];
      local: [number, number, number];
    };
  };
};
const VC22 = CLOSED_FORMS.geometry['VC-S3P-22'];

const plant = (): ReturnType<typeof createEmptyDocument> =>
  apply(createEmptyDocument(), 'define_coordinate_system', { name: 'PLANT', origin: VC22.origin, rotationDegCcw: VC22.rotationDegCcw });

type Rows = {
  points: Array<{ input: number[]; local?: number[]; world?: number[]; labelled: Record<string, number>; id?: string; tag?: string }>;
};

describe('frame conversion (VC-S3P-22)', () => {
  it('matches the closed form within 1e-6 mm and round-trips within 1e-9', () => {
    const frame = { origin: VC22.origin, rotationDegCcw: VC22.rotationDegCcw };
    const local = toLocal(frame, VC22.global);
    // the data file lists the closed form rounded to 4 decimals (866.0254 for 866.02540378...): exact value 1000 cos 30 deg, -1000 sin 30 deg
    const exact = [1000 * Math.cos(Math.PI / 6), -1000 * Math.sin(Math.PI / 6), 3000];
    exact.forEach((value, axis) => expect(Math.abs((local[axis] as number) - value)).toBeLessThan(1e-6));
    VC22.local.forEach((value, axis) => expect(Math.abs((local[axis] as number) - value)).toBeLessThan(5e-5));
    const back = toWorld(frame, local);
    VC22.global.forEach((value, axis) => expect(Math.abs((back[axis] as number) - value)).toBeLessThan(1e-9));
    for (const point of [
      [0, 0, 0],
      [123456.789, -98765.4321, 42.5],
      [-1e5, 1e5, -300],
    ] as const) {
      const round = toWorld(frame, toLocal(frame, point));
      point.forEach((value, axis) => expect(Math.abs((round[axis] as number) - value)).toBeLessThan(1e-9));
    }
  });
});

describe('define_coordinate_system', () => {
  it('stores the system with default axis names and returns it', () => {
    const result = execute(createEmptyDocument(), 'define_coordinate_system', { name: 'PLANT', origin: [1, 2, 3], rotationDegCcw: 30 });
    const system = (result.data as { system: { id: string; axisNames: string[] } }).system;
    expect(system.axisNames).toEqual(['E', 'N', 'EL']);
    expect(result.affected).toEqual([system.id]);
    expect(getCoordinates(result.document).systemOrder).toEqual([system.id]);
  });

  it('keeps custom axis names, defaults the rotation to 0 and is pure', () => {
    const doc = createEmptyDocument();
    const before = JSON.stringify(doc);
    const result = execute(doc, 'define_coordinate_system', { name: 'P', origin: [0, 0, 0], axisNames: ['X', 'Y', 'Z'] });
    expect(JSON.stringify(doc)).toBe(before);
    const system = Object.values(getCoordinates(result.document).systems)[0];
    expect(system).toMatchObject({ rotationDegCcw: 0, axisNames: ['X', 'Y', 'Z'] });
  });

  it('refuses a duplicate name and a non-mm document', () => {
    expectRefusal(plant(), 'define_coordinate_system', { name: 'PLANT', origin: [0, 0, 0] }, 'CRD_NAME_DUPLICATE', 'name');
    expectRefusal(
      { ...createEmptyDocument(), units: 'm' },
      'define_coordinate_system',
      { name: 'P', origin: [0, 0, 0] },
      'CRD_UNITS_UNSUPPORTED',
    );
  });
});

describe('coordinates_in_frame', () => {
  it('converts world points to local with labelled axes (VC-S3P-22)', () => {
    const result = data<Rows>(plant(), 'coordinates_in_frame', { system: 'PLANT', points: [VC22.global] });
    const row = result.points[0];
    VC22.local.forEach((value, axis) => expect(Math.abs((row?.local?.[axis] as number) - value)).toBeLessThan(5e-5));
    expect(row?.labelled['E']).toBeCloseTo(866.0254, 4);
    expect(row?.labelled['N']).toBeCloseTo(-500, 6);
    expect(row?.labelled['EL']).toBe(3000);
    expect(row?.input).toEqual(VC22.global);
  });

  it('converts local to world with toWorld and round-trips', () => {
    const doc = plant();
    const local = data<Rows>(doc, 'coordinates_in_frame', { system: 'PLANT', points: [[1234.5, -678.9, 10]] }).points[0]?.local as number[];
    const world = data<Rows>(doc, 'coordinates_in_frame', { system: 'PLANT', points: [local], toWorld: true }).points[0];
    [1234.5, -678.9, 10].forEach((value, axis) => expect(Math.abs((world?.world?.[axis] as number) - value)).toBeLessThan(1e-9));
    expect(world?.labelled['E']).toBe(local[0]);
  });

  it('converts the placement point of equipment, by tag or id, and accepts the system by id', () => {
    const doc = apply(equipmentScene(), 'define_coordinate_system', {
      name: 'SHIFT',
      origin: [1000, 500, 0],
      rotationDegCcw: 0,
      axisNames: ['X', 'Y', 'Z'],
    });
    const systemId = getCoordinates(doc).systemOrder[0] as string;
    const rows = data<Rows>(doc, 'coordinates_in_frame', { system: systemId, objectIds: ['P-201', 'SK-201'] }).points;
    expect(rows.map((row) => row.local)).toEqual([
      [1000, 1500, 0],
      [14000, 1500, 0],
    ]);
    expect(rows[0]).toMatchObject({ tag: 'P-201', input: [2000, 2000, 0], labelled: { X: 1000, Y: 1500, Z: 0 } });
    expect(rows[0]?.id).toMatch(/^equipment-/);
  });

  it('is pure and refuses bad input with codes', () => {
    const doc = plant();
    const before = JSON.stringify(doc);
    execute(doc, 'coordinates_in_frame', { system: 'PLANT', points: [[0, 0, 0]] });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'coordinates_in_frame', { system: 'nope', points: [[0, 0, 0]] }, 'CRD_SYSTEM_UNKNOWN');
    expectRefusal(doc, 'coordinates_in_frame', { system: 'PLANT' }, 'CRD_INPUT_INVALID');
    expectRefusal(doc, 'coordinates_in_frame', { system: 'PLANT', objectIds: ['P-1'], toWorld: true }, 'CRD_INPUT_INVALID');
    expectRefusal(doc, 'coordinates_in_frame', { system: 'PLANT', objectIds: ['nope'] }, 'CRD_OBJECT_UNKNOWN');
    expectRefusal({ ...doc, units: 'm' }, 'coordinates_in_frame', { system: 'PLANT', points: [[0, 0, 0]] }, 'CRD_UNITS_UNSUPPORTED');
  });
});

describe('add_elevation_plane and add_radial_grid', () => {
  it('stores planes (with the world elevation of a system plane) and grids', () => {
    const doc = apply(plant(), 'add_elevation_plane', { name: 'TOS', elevationMm: 6000 });
    const plane = data<{ plane: { worldElevationMm: number } }>(plant(), 'add_elevation_plane', {
      name: 'TOS',
      elevationMm: 6000,
      system: 'PLANT',
    });
    expect(plane.plane.worldElevationMm).toBe(6000);
    const shifted = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'S', origin: [0, 0, 1000] });
    expect(
      data<{ plane: { worldElevationMm: number } }>(shifted, 'add_elevation_plane', { name: 'P', elevationMm: 500, system: 'S' }).plane
        .worldElevationMm,
    ).toBe(1500);
    const grid = apply(doc, 'add_radial_grid', {
      name: 'R1',
      centre: [0, 0],
      anglesDeg: [0, 90],
      radiiMm: [1000, 2000],
      labels: ['A', 'B'],
    });
    expect(getCoordinates(grid).planeOrder).toHaveLength(1);
    expect(getCoordinates(grid).gridOrder).toHaveLength(1);
  });

  it('refuses duplicates, unknown systems, bad grids and a non-mm document; is pure', () => {
    const doc = apply(apply(plant(), 'add_elevation_plane', { name: 'TOS', elevationMm: 6000 }), 'add_radial_grid', {
      name: 'R1',
      centre: [0, 0],
      anglesDeg: [0],
      radiiMm: [1],
    });
    const before = JSON.stringify(doc);
    execute(doc, 'add_elevation_plane', { name: 'Other', elevationMm: 1 });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'add_elevation_plane', { name: 'TOS', elevationMm: 1 }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'add_elevation_plane', { name: 'N', elevationMm: 1, system: 'nope' }, 'CRD_SYSTEM_UNKNOWN');
    expectRefusal({ ...doc, units: 'm' }, 'add_elevation_plane', { name: 'N', elevationMm: 1 }, 'CRD_UNITS_UNSUPPORTED');
    const grid = { name: 'G', centre: [0, 0], anglesDeg: [0, 90], radiiMm: [1000] };
    expectRefusal(doc, 'add_radial_grid', { ...grid, name: 'R1' }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'add_radial_grid', { ...grid, system: 'nope' }, 'CRD_SYSTEM_UNKNOWN');
    expectRefusal(doc, 'add_radial_grid', { ...grid, anglesDeg: [] }, 'CRD_GRID_INVALID');
    expectRefusal(doc, 'add_radial_grid', { ...grid, radiiMm: [0] }, 'CRD_GRID_INVALID');
    expectRefusal(doc, 'add_radial_grid', { ...grid, anglesDeg: [0, 360] }, 'CRD_GRID_INVALID');
    expectRefusal(doc, 'add_radial_grid', { ...grid, radiiMm: [5, 5] }, 'CRD_GRID_INVALID');
    expectRefusal(doc, 'add_radial_grid', { ...grid, labels: ['A'] }, 'CRD_GRID_INVALID');
    expectRefusal(doc, 'add_radial_grid', { ...grid, labels: ['A', 'A'] }, 'CRD_GRID_INVALID');
    expectRefusal({ ...doc, units: 'm' }, 'add_radial_grid', grid, 'CRD_UNITS_UNSUPPORTED');
  });
});

describe('grid_point', () => {
  const build = (): ReturnType<typeof createEmptyDocument> => {
    let doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'ROT', origin: [1000, 2000, 500], rotationDegCcw: 90 });
    doc = apply(doc, 'add_radial_grid', {
      name: 'R-WORLD',
      centre: [100, 200],
      anglesDeg: [0, 90, 180],
      radiiMm: [1000, 2500],
      labels: ['A', 'B', 'C'],
    });
    doc = apply(doc, 'add_radial_grid', { name: 'R-ROT', centre: [10, 0], anglesDeg: [0, 45], radiiMm: [1000], system: 'ROT' });
    return apply(doc, 'add_elevation_plane', { name: 'DECK', elevationMm: 4000, system: 'ROT' });
  };
  type Point = { point: number[]; local: number[]; elevationMm: number; grid: { angleDeg: number; angleLabel?: string; radiusMm: number } };

  it('returns the world point at a line / circle intersection, by angle or label, at an elevation', () => {
    const doc = build();
    const byAngle = data<Point>(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 90, radiusMm: 1000 });
    expect(byAngle.point[0]).toBeCloseTo(100, 6);
    expect(byAngle.point.slice(1)).toEqual([1200, 0]);
    expect(byAngle.grid).toMatchObject({ angleDeg: 90, angleLabel: 'B', radiusMm: 1000 });
    const byLabel = data<Point>(doc, 'grid_point', { grid: 'R-WORLD', angleLabel: 'C', radiusMm: 2500, elevation: 250 });
    expect(byLabel.point[0]).toBeCloseTo(-2400, 6);
    expect(byLabel.point[1]).toBeCloseTo(200, 6);
    expect(byLabel.point[2]).toBe(250);
    expect(data<Point>(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 450, radiusMm: 1000 }).grid.angleDeg).toBe(90);
  });

  it('works in the frame of the grid and on an elevation plane', () => {
    const doc = build();
    const result = data<Point>(doc, 'grid_point', { grid: 'R-ROT', angleDeg: 45, radiusMm: 1000, elevation: 'DECK' });
    const local = [10 + 1000 * Math.cos(Math.PI / 4), 1000 * Math.sin(Math.PI / 4)];
    expect(result.local).toEqual(local);
    expect(result.point[0]).toBeCloseTo(1000 - local[1]!, 6);
    expect(result.point[1]).toBeCloseTo(2000 + local[0]!, 6);
    expect(result.point[2]).toBe(4500);
    expect(result.elevationMm).toBe(4500);
  });

  it('refuses points that are not on the grid, unknown grids and planes; is pure', () => {
    const doc = build();
    const before = JSON.stringify(doc);
    execute(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 0, radiusMm: 1000 });
    expect(JSON.stringify(doc)).toBe(before);
    expectRefusal(doc, 'grid_point', { grid: 'nope', angleDeg: 0, radiusMm: 1 }, 'CRD_GRID_UNKNOWN');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', radiusMm: 1000 }, 'CRD_GRID_POINT_INVALID');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 0, angleLabel: 'A', radiusMm: 1000 }, 'CRD_GRID_POINT_INVALID');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 30, radiusMm: 1000 }, 'CRD_GRID_POINT_INVALID');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', angleLabel: 'Z', radiusMm: 1000 }, 'CRD_GRID_POINT_INVALID');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 0, radiusMm: 1234 }, 'CRD_GRID_POINT_INVALID');
    expectRefusal(doc, 'grid_point', { grid: 'R-WORLD', angleDeg: 0, radiusMm: 1000, elevation: 'nope' }, 'CRD_PLANE_UNKNOWN');
    expectRefusal({ ...doc, units: 'm' }, 'grid_point', { grid: 'R-WORLD', angleDeg: 0, radiusMm: 1000 }, 'CRD_UNITS_UNSUPPORTED');
  });
});

describe('list_coordinate_systems and slice validation', () => {
  it('lists systems, planes and grids in definition order; empty in a new document', () => {
    expect(execute(createEmptyDocument(), 'list_coordinate_systems', {}).data).toMatchObject({
      systems: [],
      planes: [],
      grids: [],
      ships: [],
      alignments: [],
      map: null,
      active: null,
      frames: [],
    });
    const doc = apply(apply(plant(), 'add_elevation_plane', { name: 'P', elevationMm: 1 }), 'add_radial_grid', {
      name: 'G',
      centre: [0, 0],
      anglesDeg: [0],
      radiiMm: [1],
    });
    const listed = data<{ systems: unknown[]; planes: unknown[]; grids: unknown[] }>(doc, 'list_coordinate_systems', {});
    expect([listed.systems.length, listed.planes.length, listed.grids.length]).toEqual([1, 1, 1]);
  });

  it('validates the stored slice: shape, order lists and references', () => {
    const doc = apply(apply(plant(), 'add_elevation_plane', { name: 'P', elevationMm: 1, system: 'PLANT' }), 'add_radial_grid', {
      name: 'G',
      centre: [0, 0],
      anglesDeg: [0],
      radiiMm: [1],
      labels: ['A'],
      system: 'PLANT',
    });
    const slice = JSON.parse(JSON.stringify(getCoordinates(doc))) as {
      planeOrder: string[];
      gridOrder: string[];
      planes: Record<string, object>;
      grids: Record<string, object>;
    };
    expect(coordinatesErrors(slice)).toEqual([]);
    expect(coordinatesErrors(undefined)).toEqual([]);
    expect(coordinatesErrors({ ...slice, systems: { x: { id: 'x' } } }).length).toBeGreaterThan(0);
    expect(coordinatesErrors({ ...slice, systemOrder: [] })[0]).toContain('missing');
    const planeId = slice.planeOrder[0] as string;
    const gridId = slice.gridOrder[0] as string;
    expect(coordinatesErrors({ ...slice, planes: { [planeId]: { ...slice.planes[planeId], system: 'gone' } } })[0]).toContain(
      'does not exist',
    );
    expect(coordinatesErrors({ ...slice, grids: { [gridId]: { ...slice.grids[gridId], system: 'gone' } } })[0]).toContain('does not exist');
    expect(coordinatesErrors({ ...slice, grids: { [gridId]: { ...slice.grids[gridId], labels: [] } } })[0]).toContain('label');
    expect(coordinatesErrors({ ...slice, grids: { [gridId]: { ...slice.grids[gridId], radiiMm: [-1] } } }).length).toBeGreaterThan(0);
  });
});
