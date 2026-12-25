import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useStore } from '@ui/store';
import { useFlightViewStore } from '@ui/store/flightViewStore';
import { FlightPanel } from '@ui/panels/flight/FlightPanel';
import { resetStore } from '../helpers/componentEntities';
import { localDispatch as localDispatchRaw } from '../helpers/storeTestHelpers';

const flown = vi.hoisted(() => ({ calls: [] as { command: string; params: Record<string, unknown> }[], refuse: false }));

vi.mock('@ui/services/physicsCommand', () => ({
  runPhysicsCommand: (command: string, params: Record<string, unknown>): Promise<{ summary: string; data: unknown }> => {
    flown.calls.push({ command, params });
    if (flown.refuse) return Promise.resolve({ summary: "run_flight rejected: FLT_SCENARIO_UNKNOWN 'hover'", data: undefined });
    if (command === 'flight_report')
      return Promise.resolve({
        summary: 'flight_report: MARGINAL',
        data: {
          verdict: 'MARGINAL',
          limitsDefaulted: ['maxAttitudeDeg'],
          checks: [
            { name: 'thrust_margin', value: 0.34, limit: 0.3, comparison: '>=', status: 'MARGINAL', note: 'margin' },
            { name: 'final_position_error_m', value: 0.01, limit: 0.1, comparison: '<=', status: 'PASS', note: '' },
            { name: 'battery_final_soc', value: null, limit: 0.2, comparison: '>=', status: 'not_applicable', note: 'no powertrain' },
          ],
        },
      });
    return Promise.resolve({
      summary: 'run_flight: hover',
      data: {
        scenarioId: 'hover',
        durationS: 1,
        samples: 3,
        vehicle: { bodyId: 'frame', massKg: 1.115 },
        attitude: { maxTiltDeg: 1.25, maxRateDegS: 12.5 },
        tracking: { finalPositionErrorM: 0.01, rmsPositionErrorM: 0.02 },
        recoveryTimeS: null,
        control: { saturationFraction: 0.02, thrustToWeight: 1.5 },
        power: { meanShaftPowerW: 76 },
        unverified: true,
        warnings: ['FLT_OUTSIDE_VALIDATED_RANGE: rotor r1'],
        series: {
          times: [0, 0.5, 1],
          positionM: [
            [0, 0, 0],
            [0, 0, 0.1],
            [0, 0, 0.2],
          ],
          setpointM: [
            [0, 0, 0],
            [0, 0, 0],
            [0, 0, 0],
          ],
          tiltDeg: [0, 1, 0.5],
        },
        poses: {
          times: [0, 0.5, 1],
          bodies: {
            frame: {
              position: [
                [0, 0, 0],
                [0, 0, 100],
                [0, 0, 200],
              ],
            },
          },
        },
      },
    });
  },
}));

function buildScenario(): void {
  const localDispatch = (name: string, params: Record<string, unknown>): ReturnType<typeof localDispatchRaw> => {
    const r = localDispatchRaw(name, params);
    if (r.error !== undefined || r.affected.length === 0) throw new Error(r.summary);
    return r;
  };
  const box = localDispatch('add_box', { size: [100, 100, 100] }).affected[0] as string;
  localDispatch('add_rigid_body', { entityIds: [box], id: 'frame', massKg: 1, inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0] });
  const hubs: [string, number, number, 'cw' | 'ccw'][] = [
    ['r1', 180, -180, 'ccw'],
    ['r2', -180, 180, 'ccw'],
    ['r3', 180, 180, 'cw'],
    ['r4', -180, -180, 'cw'],
  ];
  for (const [id, x, y, spin] of hubs)
    localDispatch('add_rotor', {
      body: 'frame',
      id,
      hub: [x, y, 0],
      axis: [0, 0, 1],
      spin,
      rpm: 0,
      diameter: 0.254,
      thrustCoefficient: 0.1158,
      powerCoefficient: 0.0466,
      source: 'test',
    });
  localDispatch('add_flight_controller', { body: 'frame', id: 'fc', maxRpm: 7000 });
  localDispatch('define_flight_scenario', { body: 'frame', controller: 'fc', id: 'hover', durationS: 1 });
}

describe('FlightPanel', () => {
  beforeEach(() => {
    resetStore();
    flown.calls.length = 0;
    flown.refuse = false;
    useFlightViewStore.setState({ shown: true, path: [], cursor: 0 });
  });
  afterEach(cleanup);

  it('asks for a vehicle when there is none', () => {
    render(<FlightPanel />);
    expect(screen.getByTestId('flight-setup')).toHaveTextContent('Add the vehicle first');
    expect(screen.queryByTestId('flight-fly')).toBeNull();
  });

  it('goes from parts to a flight with a data sheet, then offers the next flight', () => {
    vi.spyOn(useStore.getState(), 'dispatch').mockImplementation((name, params) => void localDispatchRaw(name, params));
    localDispatchRaw('add_box', { size: [200, 200, 50] });
    for (const [x, y] of [
      [180, 180],
      [180, -180],
      [-180, 180],
      [-180, -180],
    ])
      localDispatchRaw('add_cylinder', { radius: 127, height: 4, position: [x, y, 30] });
    render(<FlightPanel />);
    const create = (): HTMLElement => screen.getByTestId('flight-create');
    expect(create()).toBeDisabled();
    for (const box of screen.getAllByRole('checkbox', { name: /Cylinder/ })) fireEvent.click(box);
    // the diameter is read from the model
    expect(screen.getByTestId('flight-diameter')).toHaveValue(254);
    for (const [field, value] of [
      ['weight', '1.1'],
      ['rpm', '7000'],
      ['lift', '800'],
      ['power', '100'],
    ])
      fireEvent.change(screen.getByTestId(`flight-${field}`), { target: { value } });
    fireEvent.click(create());
    expect(Object.values(useStore.getState().document.flight?.rotors ?? {})).toHaveLength(4);
    expect(screen.getByTestId('flight-fly')).toHaveTextContent('Fly: Climb 2 m, 10 s');
    fireEvent.click(screen.getByRole('button', { name: /Another flight/ }));
    fireEvent.change(screen.getByTestId('flight-wind'), { target: { value: '4' } });
    fireEvent.click(create());
    expect(screen.getByText('Climb 2 m, 10 s, wind 4 m/s')).toBeInTheDocument();
    vi.restoreAllMocks();
  });

  it('flies the scenario and shows verdict, metrics, warnings and checks; the path reaches the model overlay', async () => {
    buildScenario();
    render(<FlightPanel />);
    expect(screen.getByTestId('flight-scenario-hover').textContent).toMatch(/^hover1 s · autopilot$/);
    fireEvent.click(screen.getByTestId('flight-fly'));
    await waitFor(() => expect(screen.getByTestId('flight-verdict').textContent).toBe('MARGINAL'));
    expect(flown.calls.map((call) => call.command)).toEqual(['run_flight', 'flight_report']);
    expect(flown.calls[0]?.params).toEqual({ scenario: 'hover', detail: 'poses' });
    expect(screen.getByTestId('kpi-tilt').textContent).toMatch(/1\.25°/);
    expect(screen.getByTestId('flight-unverified')).toBeDefined();
    expect(screen.getByTestId('flight-warnings').textContent).toMatch(/FLT_OUTSIDE_VALIDATED_RANGE/);
    expect(screen.getByTestId('flight-check-thrust_margin').textContent).toMatch(/MARGINAL/);
    expect(screen.getByTestId('flight-check-battery_final_soc').textContent).toMatch(/n\/a/);
    // published by an effect after the verdict is drawn
    await waitFor(() => expect(useFlightViewStore.getState().path).toHaveLength(3));
  });

  it('replays: the scrubber moves the cursor shown on the model', async () => {
    buildScenario();
    render(<FlightPanel />);
    fireEvent.click(screen.getByTestId('flight-fly'));
    const scrub = await screen.findByTestId('flight-scrub');
    fireEvent.change(scrub, { target: { value: '2' } });
    expect(useFlightViewStore.getState().cursor).toBe(2);
    expect(screen.getByText(/t = 1\.00 s/)).toBeDefined();
  });

  it('marks the answer stale when the document changes, and never edits the document itself', async () => {
    buildScenario();
    render(<FlightPanel />);
    fireEvent.click(screen.getByTestId('flight-fly'));
    await screen.findByTestId('flight-verdict');
    expect(screen.queryByTestId('flight-stale')).toBeNull();
    act(() => {
      localDispatchRaw('add_box', { size: [1, 1, 1] });
    });
    expect(screen.getByTestId('flight-stale')).toBeDefined();
  });

  it('shows the refusal reason when the run gives nothing, and clears the path on unmount', async () => {
    buildScenario();
    flown.refuse = true;
    const { unmount } = render(<FlightPanel />);
    fireEvent.click(screen.getByTestId('flight-fly'));
    expect((await screen.findByRole('alert')).textContent).toMatch(/FLT_SCENARIO_UNKNOWN/);
    expect(screen.queryByTestId('flight-result')).toBeNull();
    useFlightViewStore.getState().publish([[0, 0, 0]]);
    unmount();
    expect(useFlightViewStore.getState().path).toHaveLength(0);
  });
});
