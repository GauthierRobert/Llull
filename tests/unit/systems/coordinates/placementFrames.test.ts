/** Active / explicit coordinate frame on plant equipment placement (S3P-CRD-02). */
import { describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { ACTIVE_FRAME_COMMANDS } from '@aec/systems/coordinates/inputFrame';
import { apply, expectRefusal } from '../../../helpers/commandAssertions';
import { bemParams, mmDocument, pumpParams, separatorParams, tankParams } from '../../plant/equipment/equipmentFixtures';
import type { CadDocument } from '@core/model/types';

const { orientation: _orientation, ...columnBase } = separatorParams;
const plant = (): CadDocument =>
  apply(mmDocument(), 'define_coordinate_system', { name: 'PLANT', origin: [1000, 2000, 0], rotationDegCcw: 90 });
const active = (): CadDocument => apply(plant(), 'set_active_coordinate_system', { frame: 'PLANT' });
const at = (doc: CadDocument, id: string): { location: number[]; angle: number } =>
  doc.building?.elements[id] as unknown as { location: number[]; angle: number };
const idOf = (result: { affected: string[] }): string => result.affected[0] as string;

describe('equipment placement in a frame', () => {
  it('reads location and plan rotation in the active local system; the summary and data say so', () => {
    const result = execute(active(), 'add_pump', pumpParams);
    expect(result.rejected).toBeUndefined();
    // local (2000, 3000) in a frame rotated 90 deg at (1000, 2000): world (1000 - 3000, 2000 + 2000)
    const element = at(result.document, idOf(result));
    expect(element.location[0]).toBeCloseTo(-2000, 9);
    expect(element.location[1]).toBeCloseTo(4000, 9);
    expect(element.angle).toBeCloseTo(Math.PI / 2, 12);
    expect(result.summary).toContain('read in frame PLANT (the active system)');
    expect((result.data as { inputFrame: { world: number[]; rotationAddedDeg: number; source: string } }).inputFrame).toMatchObject({
      source: 'active',
      rotationAddedDeg: expect.closeTo(90, 9),
    });
  });

  it('an explicit frame wins over the active one, "world" bypasses it, no active = unchanged', () => {
    const plain = execute(mmDocument(), 'add_pump', pumpParams);
    const unchanged = execute(plant(), 'add_pump', pumpParams);
    expect(at(unchanged.document, idOf(unchanged))).toEqual(at(plain.document, idOf(plain)));
    expect(unchanged.summary).toBe(plain.summary);
    expect((plain.data as Record<string, unknown>)['inputFrame']).toBeUndefined();
    const bypass = execute(active(), 'add_pump', { ...pumpParams, frame: 'world' });
    expect(at(bypass.document, idOf(bypass)).location).toEqual([2000, 3000]);
    expect(bypass.summary).toBe(plain.summary);
    const ship = apply(active(), 'define_ship_frames', { name: 'HULL', spacingMm: 700, origin: [100, 0, 0] });
    const explicit = execute(ship, 'add_pump', { ...pumpParams, frame: 'HULL' });
    expect(at(explicit.document, idOf(explicit)).location).toEqual([2100, 3000]);
    expect(explicit.summary).toContain('read in frame HULL = world');
    expect(explicit.summary).not.toContain('active system');
  });

  it('covers vessel, column, tank and exchanger and a ship frame with aft axes', () => {
    const aft = apply(mmDocument(), 'define_ship_frames', { name: 'AFT', spacingMm: 700, axes: { x: 'aft' } });
    const withActive = apply(aft, 'set_active_coordinate_system', { frame: 'AFT' });
    const vessel = execute(withActive, 'add_vessel', separatorParams);
    expect(at(vessel.document, idOf(vessel)).location).toEqual([-5000, 5000]);
    expect(at(vessel.document, idOf(vessel)).angle).toBeCloseTo(Math.PI, 12);
    expect(vessel.summary).toContain('the active system');
    const column = execute(withActive, 'add_process_column', { ...columnBase, tag: 'C-1' });
    expect(column.summary).toContain('the active system');
    expect(at(column.document, idOf(column)).location).toEqual([-5000, 5000]);
    const tank = execute(withActive, 'add_storage_tank', tankParams);
    expect(at(tank.document, idOf(tank)).location).toEqual([-30000, 0]);
    expect(tank.summary).toContain('read in frame AFT');
    const exchanger = execute(withActive, 'add_heat_exchanger', { ...bemParams, tag: 'E-1', location: [1000, 0] });
    expect(exchanger.rejected).toBeUndefined();
    expect(at(exchanger.document, idOf(exchanger)).location).toEqual([-1000, 0]);
  });

  it('an alignment frame places by station / offset; unknown frames and unreachable stations are refused', () => {
    const doc = apply(mmDocument(), 'define_alignment_frame', { name: 'TUN', startStation: 100, azimuthDeg: 90 });
    const result = execute(doc, 'add_pump', { ...pumpParams, location: [600, 50], frame: 'TUN' });
    // heading east: station 600 is 500 along +X, offset 50 to the right (-Y)
    expect(at(result.document, idOf(result)).location[0]).toBeCloseTo(500, 9);
    expect(at(result.document, idOf(result)).location[1]).toBeCloseTo(-50, 9);
    expectRefusal(doc, 'add_pump', { ...pumpParams, location: [50, 0], frame: 'TUN' }, 'EQP_PARAM_INVALID', 'frame');
    expectRefusal(doc, 'add_pump', { ...pumpParams, frame: 'nope' }, 'EQP_PARAM_INVALID', 'frame');
    expectRefusal(doc, 'add_vessel', { ...separatorParams, frame: 'nope' }, 'EQP_PARAM_INVALID', 'frame');
  });

  it('the active frame list is exactly the adopted commands, all registered', () => {
    expect(ACTIVE_FRAME_COMMANDS).toEqual([
      'coordinates_in_frame',
      'define_space',
      'add_elevation_plane',
      'add_radial_grid',
      'add_vessel',
      'add_process_column',
      'add_heat_exchanger',
      'add_storage_tank',
      'add_pump',
      'add_air_cooler',
      'add_fired_heater',
      'add_compressor',
      'add_filter_vessel',
      'add_skid',
      'add_designed_equipment',
      'route_pipe',
      'route_duct',
      'route_containment',
      'add_branch',
      'edit_route',
      'add_tie_in_point',
      'route_problem',
      'auto_route_pipe',
      'route_lines_order',
      'auto_route_lines',
    ]);
    const described = execute(mmDocument(), 'set_active_coordinate_system', {}).data as { honouredBy: string[] };
    expect(described.honouredBy).toEqual(ACTIVE_FRAME_COMMANDS);
    for (const name of ACTIVE_FRAME_COMMANDS) expect(execute(mmDocument(), name, {}).error?.code).not.toBe('UNKNOWN_COMMAND');
  });
});
