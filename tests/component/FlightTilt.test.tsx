import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { FlightPanel } from '@ui/panels/flight/FlightPanel';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch as localDispatchRaw, spyDispatch } from '../helpers/storeTestHelpers';

const SATURATED =
  "FLT_TILT_SERVO_SATURATED: tilt servo of rotor 'r1' could not supply the hinge moment (peak 0.900 N·m against a stall torque of 0.500 N·m) for 0.120 s";
const FALLBACK = 'FLT_MIXER_TILT_FALLBACK: on 12 controller update(s) the tilt servos left no thrust authority';

vi.mock('@ui/services/physicsCommand', () => ({
  runPhysicsCommand: (command: string): Promise<{ summary: string; data: unknown }> =>
    Promise.resolve(
      command === 'flight_report'
        ? { summary: 'flight_report: PASS', data: { verdict: 'PASS', limitsDefaulted: [], checks: [] } }
        : {
            summary: 'run_flight: hover',
            data: {
              scenarioId: 'hover',
              durationS: 1,
              samples: 3,
              vehicle: { bodyId: 'frame', massKg: 1 },
              attitude: { maxTiltDeg: 1, maxRateDegS: 1 },
              tracking: { finalPositionErrorM: 0, rmsPositionErrorM: 0 },
              control: { saturationFraction: 0, thrustToWeight: 1.5, mixerFallbackTicks: 12 },
              power: { meanShaftPowerW: 10 },
              warnings: [SATURATED, FALLBACK, 'FLT_OTHER: plain'],
              rotors: {
                r1: { finalTiltDeg: 80, servoEnergyJ: 2.6, peakHingeMomentNm: 0.9, servoStallTime: 0.12, servoMechanicalEnergyJ: 0.445 },
                r2: { finalTiltDeg: 0 },
                r3: {},
              },
              series: {
                times: [0, 0.5, 1],
                positionM: [
                  [0, 0, 0],
                  [0, 0, 0],
                  [0, 0, 0],
                ],
                setpointM: [
                  [0, 0, 0],
                  [0, 0, 0],
                  [0, 0, 0],
                ],
                tiltDeg: [0, 0, 0],
                rotors: { r1: { tiltDeg: [0, 90, 80] }, r2: { tiltDeg: [0, 0, 0] } },
              },
            },
          },
    ),
}));

function build(): void {
  const run = (name: string, params: Record<string, unknown>): ReturnType<typeof localDispatchRaw> => {
    const r = localDispatchRaw(name, params);
    if (r.error !== undefined) throw new Error(r.summary);
    return r;
  };
  const box = run('add_box', { size: [100, 100, 100] }).affected[0] as string;
  run('add_rigid_body', { entityIds: [box], id: 'frame', massKg: 1, inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0] });
  for (const [id, x] of [
    ['r1', 180],
    ['r2', -180],
  ] as const)
    run('add_rotor', {
      body: 'frame',
      id,
      hub: [x, 0, 0],
      axis: [0, 0, 1],
      spin: 'ccw',
      rpm: 0,
      diameter: 0.254,
      thrustCoefficient: 0.1158,
      powerCoefficient: 0.0466,
      source: 'test',
    });
  run('set_rotor_tilt', { rotor: 'r1', axis: [0, 1, 0], minDeg: 0, maxDeg: 90, rateDegS: 30, stallTorqueNm: 0.5 });
  run('define_flight_scenario', { body: 'frame', id: 'hover', durationS: 1 });
}

describe('Flight panel: tilt servos', () => {
  beforeEach(() => {
    resetStore();
    useFlightViewStore.setState({ shown: true, path: [], cursor: 0 });
    build();
  });
  afterEach(cleanup);

  it('shows the tilt row for a servo rotor only, with an Add action for a plain one', () => {
    render(<FlightPanel />);
    const row = screen.getByTestId('tilt-row-r1').textContent ?? '';
    expect(row).toMatch(/about \[0, 1, 0\]/);
    expect(row).toMatch(/\[0, 90\]°/);
    expect(row).toMatch(/30 °\/s/);
    expect(row).toMatch(/stall 0\.5 N·m/);
    expect(screen.queryByTestId('tilt-row-r2')).toBeNull();
    expect(screen.getByTestId('tilt-edit-r1').textContent).toBe('Edit tilt servo');
    expect(screen.getByTestId('tilt-edit-r2').textContent).toBe('Add tilt servo');
  });

  it('edits a servo through set_rotor_tilt with the typed params, blank fields left out', () => {
    render(<FlightPanel />);
    const dispatch = spyDispatch();
    fireEvent.click(screen.getByTestId('tilt-edit-r1'));
    const form = within(screen.getByTestId('tilt-form-r1'));
    expect((form.getByTestId('tilt-maxDeg') as HTMLInputElement).value).toBe('90');
    fireEvent.change(form.getByTestId('tilt-maxDeg'), { target: { value: '95' } });
    fireEvent.change(form.getByTestId('tilt-timeConstantS'), { target: { value: '0.1' } });
    fireEvent.change(form.getByTestId('tilt-stallTorqueNm'), { target: { value: '' } });
    fireEvent.click(form.getByTestId('tilt-apply-r1'));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch.mock.calls[0]?.[0]).toBe('set_rotor_tilt');
    expect(dispatch.mock.calls[0]?.[1]).toEqual({
      rotor: 'r1',
      axis: [0, 1, 0],
      minDeg: 0,
      maxDeg: 95,
      initialDeg: 0,
      rateDegS: 30,
      timeConstantS: 0.1,
    });
  });

  it('adds a servo to a plain rotor with the default form and refuses a non-number before dispatching', () => {
    render(<FlightPanel />);
    const dispatch = spyDispatch();
    fireEvent.click(screen.getByTestId('tilt-edit-r2'));
    const form = within(screen.getByTestId('tilt-form-r2'));
    fireEvent.change(form.getByTestId('tilt-maxDeg'), { target: { value: 'abc' } });
    fireEvent.click(form.getByTestId('tilt-apply-r2'));
    expect(dispatch).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).toMatch(/upper limit/);
    fireEvent.change(form.getByTestId('tilt-maxDeg'), { target: { value: '60' } });
    fireEvent.click(form.getByTestId('tilt-apply-r2'));
    expect(dispatch.mock.calls[0]?.[1]).toMatchObject({ rotor: 'r2', axis: [0, 1, 0], minDeg: 0, maxDeg: 60, initialDeg: 0 });
  });

  it('shows the run results per tilting rotor, the warnings with their messages and the angle plot', async () => {
    render(<FlightPanel />);
    fireEvent.click(screen.getByTestId('flight-fly'));
    await waitFor(() => expect(screen.getByTestId('flight-tilt')).toBeDefined());
    const r1 = screen.getByTestId('tilt-result-r1').textContent ?? '';
    expect(r1).toMatch(/final 80°/);
    expect(r1).toMatch(/peak 90°/);
    expect(r1).toMatch(/electrical 2\.6 J/);
    expect(r1).toMatch(/mechanical 445 mJ/);
    expect(r1).toMatch(/peak hinge 900 mN·m/);
    expect(r1).toMatch(/stall time 0\.12 s/);
    expect(screen.getByTestId('tilt-result-r2').textContent).toMatch(/final 0°/);
    expect(screen.queryByTestId('tilt-result-r3')).toBeNull();
    expect(screen.getByTestId('tilt-saturated-r1').textContent).toMatch(/hinge moment/);
    expect(screen.queryByTestId('tilt-saturated-r2')).toBeNull();
    expect(screen.getByTestId('tilt-mixer-fallback').textContent).toMatch(/FLT_MIXER_TILT_FALLBACK.*\(12 updates\)/);
    expect(screen.getByTestId('flight-chart-servo-tilt')).toBeDefined();
    expect(screen.getByTestId('flight-warnings').textContent).toBe('FLT_OTHER: plain');
  });
});
