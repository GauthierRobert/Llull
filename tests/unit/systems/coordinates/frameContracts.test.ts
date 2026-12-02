/** Review contracts of the frame commands: params match the slice schema, the active frame is never silently ignored, names and mixed inputs are refused. */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import type { Vec3 } from '@core/model/vectors';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { ACTIVE_FRAME_COMMANDS } from '@aec/systems/coordinates/inputFrame';
import { boxIn, frameRequest, frameSettings, pointIn } from '@aec/plant/piping/commands/frameInputs';
import type { RouteBasis } from '@aec/systems/coordinates/routeFrame';
import { coordinatesErrors } from '@aec/systems/coordinates/validate';
import { getCoordinates } from '@aec/systems/coordinates/model';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import {
  autoCall,
  bemParams,
  branchCall,
  columnBase,
  ductCall,
  editCall,
  pipeCall,
  plantBase,
  pumpParams,
  separatorParams,
  tankParams,
  tieCall,
  trayCall,
} from './frameFixtures';

const roundTrips = (doc: CadDocument): void => {
  expect(coordinatesErrors(getCoordinates(doc))).toEqual([]);
  expect(() => deserializeDocument(serializeDocument(doc))).not.toThrow();
};

describe('params match the slice schema (edges survive a save / load)', () => {
  const edges: Array<[string, Record<string, unknown>]> = [
    ['define_map_conversion', { eastings: 1e15, northings: -1e15, height: -1e9, scale: 1e300, epsg: 1 }],
    ['define_map_conversion', { eastings: 0, northings: 0, scale: 1e-300, xAxisAbscissa: 1e-200, xAxisOrdinate: 1e-200, crsName: '' }],
    ['define_map_conversion', { eastings: 0, northings: 0, xAxisAbscissa: -3, xAxisOrdinate: 4 }],
    ['define_ship_frames', { name: 'a', spacingMm: 1e-300, prefix: '', rotationDegCcw: 1e9, origin: [1e15, -1e15, 0] }],
    ['define_ship_frames', { name: 'b', spacingMm: 1e300, axes: { x: 'aft', y: 'starboard', z: 'down' } }],
    ['define_ship_frames', { name: 'c', spacingTable: Array.from({ length: 1000 }, (_, k) => ({ fromFrame: k, spacingMm: 1 + k })) }],
    ['define_alignment_frame', { name: 'd', start: [1e15, -1e15], startStation: -1e9, azimuthDeg: 1e9 }],
    ['define_alignment_frame', { name: 'e', segments: [{ kind: 'arc', length: 1e-300, radius: 1e-300, turn: 'right' }] }],
    ['define_alignment_frame', { name: 'f', segments: Array.from({ length: 10000 }, () => ({ kind: 'line', length: 1 })) }],
  ];
  it.each(edges)('%s %j', (name, params) => {
    const result = execute(createEmptyDocument(), name, params);
    expect(result.rejected, result.summary).toBeUndefined();
    roundTrips(result.document);
  });

  it('frame-read points: a huge coordinate under a 90 degree frame is stored finite and round-trips, a non-finite world point is refused', () => {
    const doc = apply(plantBase(), 'define_coordinate_system', { name: 'R', origin: [0, 0, 0], rotationDegCcw: 90 });
    const huge = execute(doc, 'add_tie_in_point', { ...tieCall, position: [1e303, 0, 0], frame: 'R' });
    expect(huge.rejected, huge.summary).toBeUndefined();
    const port = huge.document.plant?.piping?.tieIns[huge.affected[0] as string]?.port.position as readonly number[];
    expect(port.every(Number.isFinite)).toBe(true);
    expect(() => deserializeDocument(serializeDocument(huge.document))).not.toThrow();
    const overflow = {
      name: 'X',
      source: 'explicit',
      input: { frame: { name: 'X', toWorld: () => [Infinity, 0, 0] }, source: 'explicit' },
    };
    expect(pointIn(overflow as unknown as RouteBasis, [1, 2, 3])).toContain('not a finite point');
  });

  it('a frame that cannot place a point gives its reason through every converter, never a partial request', () => {
    const place = (point: readonly number[]): number[] | null => ((point[0] as number) > 10 ? null : [...point]);
    const stub = {
      name: 'X',
      source: 'explicit',
      columns: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ],
      input: { frame: { name: 'X', toWorld: place }, source: 'explicit' },
    } as unknown as RouteBasis;
    const bad: Vec3 = [99, 0, 0];
    const good: Vec3 = [1, 0, 0];
    expect(pointIn(stub, bad)).toContain('no world position');
    expect(boxIn(stub, { min: bad, max: good })).toContain('no world position');
    expect(boxIn(stub, { min: good, max: bad })).toContain('no world position');
    expect(frameSettings(stub, { keepOutBoxes: [{ min: good, max: bad }] })).toContain('keepOutBoxes.0');
    const end = (point: Vec3): { point: Vec3; direction: Vec3 } => ({ point, direction: [1, 0, 0] });
    const request = { lineId: 'L', grid: 50 };
    expect(frameRequest(stub, { ...request, from: end(bad), to: end(good) })).toContain('from:');
    expect(frameRequest(stub, { ...request, from: end(good), to: end(bad) })).toContain('to:');
    expect(frameRequest(stub, { ...request, from: end(good), to: end(good), preferElevations: [1] })).toMatchObject({
      preferElevations: [1],
    });
  });

  it('refuses what the schema would refuse on load: epsg 0, scale 0, over-long tables', () => {
    const base = createEmptyDocument();
    expect(execute(base, 'define_map_conversion', { eastings: 1, northings: 2, epsg: 0 }).rejected).toBe(true);
    expect(execute(base, 'define_map_conversion', { eastings: 1, northings: 2, epsg: 1.5 }).rejected).toBe(true);
    expect(execute(base, 'define_map_conversion', { eastings: 1, northings: 2, scale: 0 }).rejected).toBe(true);
    const table = Array.from({ length: 1001 }, (_, k) => ({ fromFrame: k, spacingMm: 1 }));
    expect(execute(base, 'define_ship_frames', { name: 's', spacingTable: table }).rejected).toBe(true);
    const segments = Array.from({ length: 10001 }, () => ({ kind: 'line', length: 1 }));
    expect(execute(base, 'define_alignment_frame', { name: 'a', segments }).rejected).toBe(true);
  });

  it('the slice schema carries the command caps', () => {
    const doc = apply(apply(createEmptyDocument(), 'define_ship_frames', { name: 's', spacingMm: 1 }), 'define_alignment_frame', {
      name: 'a',
    });
    const slice = JSON.parse(JSON.stringify(getCoordinates(doc))) as Record<string, Record<string, Record<string, unknown>>>;
    const [shipId, alnId] = [Object.keys(slice['ships'] ?? {})[0] as string, Object.keys(slice['alignments'] ?? {})[0] as string];
    const rows = Array.from({ length: 1001 }, (_, k) => ({ fromFrame: k, spacingMm: 1 }));
    expect(coordinatesErrors({ ...slice, ships: { [shipId]: { ...slice['ships']?.[shipId], spacing: rows } } }).length).toBeGreaterThan(0);
    const segments = Array.from({ length: 10001 }, () => ({ kind: 'line', length: 1 }));
    expect(coordinatesErrors({ ...slice, alignments: { [alnId]: { ...slice['alignments']?.[alnId], segments } } }).length).toBeGreaterThan(
      0,
    );
  });
});

describe('every ACTIVE_FRAME_COMMANDS entry under every frame kind: a conversion with a note, or a named refusal, never silent world', () => {
  const frames = (): Record<string, CadDocument> => {
    const base = plantBase();
    return {
      local: apply(base, 'define_coordinate_system', { name: 'F', origin: [1000, 2000, 1000], rotationDegCcw: 30 }),
      ship: apply(base, 'define_ship_frames', { name: 'F', spacingMm: 700, origin: [1000, 2000, 1000] }),
      map: apply(base, 'define_map_conversion', { eastings: 0, northings: 0, height: 0, xAxisAbscissa: 0.6, xAxisOrdinate: 0.8 }),
      alignment: apply(base, 'define_alignment_frame', { name: 'F', start: [1000, 2000], azimuthDeg: 30 }),
    };
  };
  const calls: Record<string, Record<string, unknown> | ((doc: CadDocument) => Record<string, unknown>)> = {
    coordinates_in_frame: { points: [[3000, 4000, 5]] },
    define_space: { name: 'S', kind: 'area', box: { min: [0, 0, 0], max: [100, 100, 100] } },
    add_elevation_plane: { name: 'P', elevationMm: 3000 },
    add_radial_grid: { name: 'G', centre: [0, 0], anglesDeg: [0], radiiMm: [100] },
    add_vessel: separatorParams,
    add_process_column: columnBase,
    add_heat_exchanger: bemParams,
    add_storage_tank: tankParams,
    add_pump: pumpParams,
    add_air_cooler: {
      tag: 'E-9',
      location: [2000, 3000],
      bays: 1,
      tubeLengthMm: 6000,
      bundleWidthMm: 2000,
      fansPerBay: 2,
      fanDiameterMm: 2000,
      elevationMm: 3000,
      headers: { inletDn: 200, outletDn: 150 },
    },
    add_fired_heater: {
      tag: 'H-9',
      location: [2000, 3000],
      type: 'box',
      firebox: { lengthMm: 4000, widthMm: 3000, heightMm: 4000 },
      stackDiameterMm: 1000,
      stackHeightMm: 8000,
      coil: { inletDn: 100, outletDn: 100 },
    },
    add_compressor: {
      tag: 'K-9',
      location: [2000, 3000],
      type: 'centrifugal',
      casing: { lengthMm: 2000, widthMm: 1500, heightMm: 1500 },
      driver: { type: 'electric_motor', lengthMm: 1500 },
      nozzles: { suctionDn: 200, dischargeDn: 150 },
    },
    add_filter_vessel: { ...separatorParams, tag: 'F-9' },
    add_designed_equipment: {
      tag: 'D-9',
      location: [2000, 3000],
      parts: [{ shape: 'cylinder', position: [0, 0, 1000], diameterMm: 1000, heightMm: 2000 }],
    },
    add_skid: { tag: 'SK-9', location: [2000, 3000], lengthMm: 3000, widthMm: 2000 },
    route_pipe: pipeCall,
    route_duct: ductCall,
    route_containment: trayCall,
    add_branch: branchCall,
    edit_route: editCall,
    add_tie_in_point: tieCall,
    route_problem: autoCall,
    auto_route_pipe: autoCall,
    route_lines_order: (doc) => ({ lines: [autoCall(doc)] }),
    auto_route_lines: (doc) => ({ lines: [autoCall(doc)] }),
  };
  const LINES_COMMANDS = ['route_lines_order', 'auto_route_lines'];
  const callOf = (name: string, doc: CadDocument): Record<string, unknown> => {
    const call = calls[name];
    return typeof call === 'function' ? call(doc) : (call as Record<string, unknown>);
  };

  it('has a call for every adopted command', () => {
    expect(Object.keys(calls).sort()).toEqual([...ACTIVE_FRAME_COMMANDS].sort());
  });

  for (const kind of ['local', 'ship', 'map', 'alignment'] as const) {
    it(`active ${kind} frame`, () => {
      const doc = apply(frames()[kind] as CadDocument, 'set_active_coordinate_system', { frame: kind === 'map' ? 'map' : 'F' });
      for (const name of ACTIVE_FRAME_COMMANDS) {
        const result = execute(doc, name, callOf(name, doc));
        const converted = result.rejected !== true && /active system/.test(result.summary);
        const refused = result.rejected === true && /active|frame/i.test(result.summary);
        expect(converted || refused, `${name} under ${kind}: ${result.summary}`).toBe(true);
        if (name === 'coordinates_in_frame') continue;
        // the world-bypassing form never refuses because of the frame
        const bypass = execute(doc, name, {
          ...callOf(name, doc),
          ...(name === 'add_elevation_plane' || name === 'add_radial_grid'
            ? { system: 'world' }
            : LINES_COMMANDS.includes(name)
              ? { common: { frame: 'world' } }
              : { frame: 'world' }),
        });
        expect(bypass.rejected, `${name} bypass: ${bypass.summary}`).toBeUndefined();
        expect(bypass.summary).not.toContain('active system');
      }
    });
  }

  it('the elevation plane of an active ship frame is refused by name, not read as world', () => {
    const doc = apply(frames()['ship'] as CadDocument, 'set_active_coordinate_system', { frame: 'F' });
    expectRefusal(doc, 'add_elevation_plane', { name: 'P', elevationMm: 3000 }, 'CRD_ACTIVE_UNSUPPORTED');
    expectRefusal(doc, 'add_radial_grid', callOf('add_radial_grid', doc), 'CRD_ACTIVE_UNSUPPORTED');
    const given = apply(doc, 'define_coordinate_system', { name: 'L', origin: [0, 0, 1000] });
    expect(execute(given, 'add_elevation_plane', { name: 'P', elevationMm: 3000, system: 'L' }).rejected).toBeUndefined();
  });

  it('define_space refuses an alignment frame with its own code, naming the active frame', () => {
    const doc = apply(frames()['alignment'] as CadDocument, 'set_active_coordinate_system', { frame: 'F' });
    const result = expectRefusal(doc, 'define_space', callOf('define_space', doc), 'SPC_FRAME_UNSUPPORTED');
    expect(result.summary).toContain('the active frame F');
    expect(result.error?.paths ?? []).not.toContain('frame');
    const explicit = expectRefusal(
      frames()['alignment'] as CadDocument,
      'define_space',
      { ...callOf('define_space', doc), frame: 'F' },
      'SPC_FRAME_UNSUPPORTED',
      'frame',
    );
    expect(explicit.summary).not.toContain('active frame');
  });
});

describe('names and mixed inputs', () => {
  it('reserves "world" and refuses a name equal to an existing frame id', () => {
    const doc = apply(createEmptyDocument(), 'define_coordinate_system', { name: 'P', origin: [0, 0, 0] });
    const id = getCoordinates(doc).systemOrder[0] as string;
    expectRefusal(doc, 'define_coordinate_system', { name: 'world', origin: [0, 0, 0] }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'define_ship_frames', { name: 'world', spacingMm: 1 }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'define_alignment_frame', { name: 'world' }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'define_coordinate_system', { name: id, origin: [0, 0, 0] }, 'CRD_NAME_DUPLICATE');
    expectRefusal(doc, 'define_ship_frames', { name: id, spacingMm: 1 }, 'CRD_NAME_DUPLICATE');
  });

  it('refuses stationOffset / frameOffsets mixed with world points unless toWorld is true', () => {
    const doc = apply(apply(createEmptyDocument(), 'define_alignment_frame', { name: 'A' }), 'define_ship_frames', {
      name: 'H',
      spacingMm: 1,
    });
    expectRefusal(doc, 'coordinates_in_frame', { frame: 'A', points: [[1, 2, 3]], stationOffset: [[1, 2]] }, 'CRD_INPUT_INVALID');
    expectRefusal(doc, 'coordinates_in_frame', { frame: 'H', points: [[1, 2, 3]], frameOffsets: [{ frame: 1 }] }, 'CRD_INPUT_INVALID');
    const both = execute(doc, 'coordinates_in_frame', { frame: 'A', toWorld: true, points: [[1, 2, 3]], stationOffset: [[1, 2]] });
    expect(both.rejected).toBeUndefined();
    expect((both.data as { points: unknown[] }).points).toHaveLength(2);
  });
});

describe('export_ifc says when the site CRS ground scale changes heights', () => {
  const ifc = (doc: CadDocument): { warnings: Array<{ code: string; message: string }> } =>
    execute(apply(doc, 'add_level', { name: 'L0' }), 'export_ifc', {}).data as { warnings: Array<{ code: string; message: string }> };
  const site = (mode: 'grid' | 'ground'): CadDocument =>
    apply(
      apply(createEmptyDocument(), 'set_site_context', { latitudeDeg: 48.2, longitudeDeg: 16.37, dateTime: '2026-06-21T14:30:00+02:00' }),
      'set_site_crs',
      { epsg: 32633, scaleMode: mode },
    );

  it('warns IFC_MAP_HEIGHT_SCALE for a ground-scale site CRS only', () => {
    expect(ifc(site('ground')).warnings.map((w) => w.code)).toContain('IFC_MAP_HEIGHT_SCALE');
    expect(ifc(site('grid')).warnings.map((w) => w.code)).not.toContain('IFC_MAP_HEIGHT_SCALE');
    const explicit = apply(site('ground'), 'define_map_conversion', { eastings: 1, northings: 2, scale: 0.9996 });
    expect(ifc(explicit).warnings.map((w) => w.code)).not.toContain('IFC_MAP_HEIGHT_SCALE');
  });
});
