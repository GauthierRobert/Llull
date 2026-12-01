import { describe, expect, it } from 'vitest';
import { listCommands } from '@core/commands/registry';
import { TOOLSETS, toolsetOf } from '@protocol/toolsets';

const FLIGHT = [
  'add_flight_controller',
  'define_flight_scenario',
  'add_battery',
  'add_flight_powertrain',
  'generate_aero_table',
  'set_pivot_wing_mass',
  'set_rotor_tilt',
  'estimate_endurance',
  'run_flight',
  'flight_report',
  'trim_flight',
  'linearize_flight',
  'sitl_bridge',
];

describe('flight toolset (13 FLT M2b)', () => {
  it('lists the flight tools, each registered and in exactly one toolset', () => {
    const registered = new Set(listCommands().map((command) => command.name));
    expect([...TOOLSETS.flight]).toEqual(FLIGHT);
    for (const name of FLIGHT) {
      expect(registered.has(name), name).toBe(true);
      expect(toolsetOf(name), name).toBe('flight');
      expect(
        Object.entries(TOOLSETS)
          .filter(([, list]) => list.includes(name))
          .map(([toolset]) => toolset),
      ).toEqual(['flight']);
    }
  });

  it('leaves the rigid-body tools in assembly', () => {
    expect(toolsetOf('simulate_motion')).toBe('assembly');
    expect(toolsetOf('render_motion')).toBe('assembly');
    expect(toolsetOf('add_rotor')).toBe('assembly');
  });
});
