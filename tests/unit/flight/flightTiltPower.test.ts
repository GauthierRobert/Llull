/** 13 FLT-D54: tilt servo electrical power (holdPowerW + energyPerDegJ · |θ̇|) on the powertrain bus, the per-rotor ledger and estimate_endurance. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import type { FlightMetrics } from '@dynamics/flight/flightMetrics';
import { servoPowerW, tiltProblem } from '@dynamics/flight/rotorTilt';
import { flightDocument } from '@dynamics/flight/document';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';
import { flightData, G, quadDrone, step } from './flightFixture';

beforeAll(async () => {
  setPhysicsEngine(await createMujocoPhysics());
});
afterAll(() => setPhysicsEngine(null));

const MASS = 1.115;
const HUBS: Record<string, [number, number]> = { r1: [180, -180], r2: [-180, 180], r3: [180, 180], r4: [-180, -180] };
const MOTOR = {
  nominalVoltageV: 14.8,
  terminalResistanceOhm: 0.1,
  torqueConstantNmPerA: 60 / (2 * Math.PI * 920),
  rotorInertiaKgM2: 1e-5,
  noLoadCurrentA: 0.5,
  peakCurrentA: 30,
};
const HOLD_W = 0.5;
const J_PER_DEG = 0.02;

/** Canted quad on a 4S pack: every servo rate-limited to 30 deg/s, `power` its servo power model; the scenario runs 4 s and commands 30° at t = 1 s (1 s of travel). */
function poweredQuad(power: Record<string, unknown>, capacityMah = 5600): CadDocument {
  let doc = quadDrone(MASS);
  for (const [id, [x, y]] of Object.entries(HUBS))
    doc = step(doc, 'set_rotor_tilt', { rotor: id, axis: [-y, x, 0], minDeg: -40, maxDeg: 40, rateDegS: 30, ...power }).doc;
  doc = step(doc, 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc;
  doc = step(doc, 'add_battery', { id: 'pack', cellsSeries: 4, capacityMah, internalResistanceOhm: 0.04, source: 'test pack' }).doc;
  doc = step(doc, 'add_flight_powertrain', {
    id: 'pt',
    battery: 'pack',
    rotors: ['r1', 'r2', 'r3', 'r4'],
    datasheet: MOTOR,
    motorSource: 'test motor',
    escEfficiency: 0.95,
  }).doc;
  const tiltDeg = { r1: 30, r2: 30, r3: 30, r4: 30 };
  return step(doc, 'define_flight_scenario', {
    body: 'frame',
    controller: 'fc',
    id: 's',
    durationS: 4,
    setpoints: [{ t: 0 }, { t: 1, tiltDeg }],
  }).doc;
}

const run = (doc: CadDocument): FlightMetrics =>
  flightData(doc, 'run_flight', { scenario: 's', timestep: 0.0025 }) as unknown as FlightMetrics;

describe('servo power law', () => {
  it('P = holdPowerW + energyPerDegJ · |rate|; absent parameters are 0', () => {
    const tilt = { axis: [0, 1, 0], minDeg: -30, maxDeg: 30, initialDeg: 0 } as const;
    expect(servoPowerW(tilt, 50)).toBe(0);
    expect(servoPowerW({ ...tilt, holdPowerW: 0.5 }, 50)).toBe(0.5);
    expect(servoPowerW({ ...tilt, holdPowerW: 0.5, energyPerDegJ: 0.02 }, -50)).toBeCloseTo(1.5, 12);
  });

  it('refuses negative or non-finite parameters', () => {
    const tilt = { axis: [0, 1, 0], minDeg: -30, maxDeg: 30, initialDeg: 0 } as const;
    expect(tiltProblem({ ...tilt, holdPowerW: -1 })).toContain('hold power');
    expect(tiltProblem({ ...tilt, energyPerDegJ: Number.NaN })).toContain('energy per degree');
    expect(tiltProblem({ ...tilt, holdPowerW: 1, energyPerDegJ: 0 })).toBeNull();
  });
});

describe('run_flight books the servo energy', () => {
  it('per rotor: hold · 4 s + J/deg · 30° of travel = 2.6 J; the pack gives the 4 · 2.6 J more', () => {
    const withPower = run(poweredQuad({ holdPowerW: HOLD_W, energyPerDegJ: J_PER_DEG }));
    const without = run(poweredQuad({}));
    for (const rotor of Object.values(withPower.rotors)) {
      expect(rotor.servoEnergyJ).toBeCloseTo(HOLD_W * 4 + J_PER_DEG * 30, 6);
      expect(rotor.finalTiltDeg).toBeCloseTo(30, 6);
    }
    for (const rotor of Object.values(without.rotors)) expect(rotor).not.toHaveProperty('servoEnergyJ');
    const extraJ = ((withPower.battery['pt']?.energyWh ?? 0) - (without.battery['pt']?.energyWh ?? 0)) * 3600;
    // terminal energy = bus energy (V · I = P): exactly the 4 · 2.6 = 10.4 J of the servos
    expect(extraJ).toBeCloseTo(4 * 2.6, 3);
  });

  it('a servo with only a hold power is booked without travel energy; a powertrain-less rotor still reports its own energy', () => {
    const hold = run(poweredQuad({ holdPowerW: 2 }));
    for (const rotor of Object.values(hold.rotors)) expect(rotor.servoEnergyJ).toBeCloseTo(8, 6);
    let doc = quadDrone(MASS);
    doc = step(doc, 'set_rotor_tilt', { rotor: 'r1', axis: [1, 0, 0], minDeg: -40, maxDeg: 40, holdPowerW: 1 }).doc;
    doc = step(doc, 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1 }).doc;
    expect(run(doc).rotors['r1']?.servoEnergyJ).toBeCloseTo(1, 6);
  });

  it('a pack past its cut-off stops the servo draw and its booking', () => {
    const doc = poweredQuad({ holdPowerW: 1 }, 5);
    const cut = execute(doc, 'run_flight', { scenario: 's', timestep: 0.0025 });
    expect(cut.data).toBeDefined();
    const metrics = cut.data as unknown as FlightMetrics;
    const cutoff = metrics.battery['pt']?.cutoffAtS ?? null;
    expect(cutoff).not.toBeNull();
    expect(cutoff ?? 4).toBeLessThan(4);
    for (const rotor of Object.values(metrics.rotors)) expect(rotor.servoEnergyJ).toBeCloseTo(cutoff ?? 0, 1);
  });

  it('is deterministic', () => {
    const doc = poweredQuad({ holdPowerW: HOLD_W, energyPerDegJ: J_PER_DEG });
    expect(JSON.stringify(flightData(doc, 'run_flight', { scenario: 's', timestep: 0.0025 }))).toBe(
      JSON.stringify(flightData(doc, 'run_flight', { scenario: 's', timestep: 0.0025 })),
    );
  });
});

describe('set_rotor_tilt servo power input', () => {
  const base = { rotor: 'r1', axis: [1, 0, 0], minDeg: -30, maxDeg: 30 };
  it('stores both numbers, reports them, validates on load, is pure', () => {
    const doc = quadDrone(MASS);
    const result = execute(doc, 'set_rotor_tilt', { ...base, holdPowerW: 0.5, energyPerDegJ: 0.02 });
    expect(result.document.flight?.rotors['r1']?.tilt).toMatchObject({ holdPowerW: 0.5, energyPerDegJ: 0.02 });
    expect(result.summary).toContain('servo power 0.5000 W + 0.02000 J/deg');
    expect(flightDocument.validate(JSON.parse(JSON.stringify(result.document)) as Record<string, unknown>)).toEqual([]);
    expectPure(doc, () => execute(doc, 'set_rotor_tilt', { ...base, holdPowerW: 1 }));
    const raw = JSON.parse(JSON.stringify(result.document)) as { flight: { rotors: { r1: { tilt: Record<string, number> } } } };
    raw.flight.rotors.r1.tilt['holdPowerW'] = -3;
    expect(flightDocument.validate(raw as unknown as Record<string, unknown>).join()).toContain('holdPowerW');
  });

  it.each([{ holdPowerW: -1 }, { energyPerDegJ: -0.1 }])('is a no-op for %j', (override) => {
    const doc = quadDrone(MASS);
    expectNoOp(execute(doc, 'set_rotor_tilt', { ...base, ...override }), doc, 'invalid params');
  });
});

describe('estimate_endurance with tilting rotors', () => {
  const endurance = (
    doc: CadDocument,
    params: Record<string, unknown>,
  ): { bus: Record<string, number>; rotors: Record<string, number>[] } => {
    const result = execute(doc, 'estimate_endurance', { powertrain: 'pt', totalThrustN: MASS * G, ...params });
    if (result.data === undefined) throw new Error(result.summary);
    return result.data as { bus: Record<string, number>; rotors: Record<string, number>[] };
  };
  const doc = poweredQuad({ holdPowerW: HOLD_W });

  it('a hover with the rotors canted 25° needs T = m g / (4 cos θ) per rotor; the hold power joins the bus', () => {
    const flat = endurance(doc, {});
    const canted = endurance(doc, { tiltDeg: { r1: 25, r2: 25, r3: 25, r4: 25 } });
    const thrust = (MASS * G) / 4 / Math.cos((25 * Math.PI) / 180);
    for (const rotor of canted.rotors) expect(rotor['thrustN']).toBeCloseTo(thrust, 9);
    for (const rotor of flat.rotors) expect(rotor['thrustN']).toBeCloseTo((MASS * G) / 4, 9);
    expect(canted.rotors[0]?.['tiltDeg']).toBe(25);
    expect(flat.bus['servoHoldPowerW']).toBeCloseTo(4 * HOLD_W, 12);
    // the servo's 2 W is part of the bus power: with the model off the same hover draws exactly 2 W less
    const off = endurance(poweredQuad({}), {});
    expect(off.bus).not.toHaveProperty('servoHoldPowerW');
    expect((flat.bus['electricalPowerW'] ?? 0) - (off.bus['electricalPowerW'] ?? 0)).toBeCloseTo(4 * HOLD_W, 9);
    expect(endurance(doc, { tiltDeg: { r1: 25, r2: 25, r3: 25, r4: 25 } }).bus['currentA']).toBeGreaterThan(flat.bus['currentA'] ?? 0);
  });

  it.each([
    ['an unknown rotor', { tiltDeg: { ghost: 5 } }, 'not a rotor with a tilt servo'],
    ['an angle outside the limits', { tiltDeg: { r1: 55 } }, 'outside its servo limits'],
  ])('is a no-op for %s', (_, params, text) => {
    expectNoOp(execute(doc, 'estimate_endurance', { powertrain: 'pt', totalThrustN: MASS * G, ...params }), doc, text);
  });

  it('a rotor turned to the horizontal cannot share a thrust measured along the vehicle axis', () => {
    const wide = step(doc, 'set_rotor_tilt', { rotor: 'r1', axis: [-HUBS['r1']![1], HUBS['r1']![0], 0], minDeg: -90, maxDeg: 90 }).doc;
    expectNoOp(execute(wide, 'estimate_endurance', { powertrain: 'pt', totalThrustN: 5, tiltDeg: { r1: 90 } }), wide, 'less than cos 89°');
  });
});
