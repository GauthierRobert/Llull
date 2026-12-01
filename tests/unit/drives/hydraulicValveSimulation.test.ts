/** Valve modes of the hydraulic cylinder run by simulate_motion (PHY-23 DRV-V1, 13.44): steady states against closed forms on MuJoCo and the reference engine, ledger closure. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine, type PhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { circleArea } from '@dynamics/sim/hydraulic/hydraulicLaws';
import type { HydraulicRunData } from '@dynamics/sim/hydraulic/report';
import type { LedgerData } from '@dynamics/sim/ledger';
import { noGravity, runSteps } from './fixtures';

const SUPPLY = 1e7;
const BORE = 0.05;
const ROD = 0.022;
const CD = 0.62;
const RHO = 850;
const MASS = 120;
const AREA = circleArea(BORE);
const LPM_PER_MPA = 1e-3 / 60 / 1e6;
/** Orifice flow coefficient of a fully open valve of `mm2`, m³/s per sqrt(Pa). */
const flowCoefficient = (mm2: number): number => CD * mm2 * 1e-6 * Math.sqrt(2 / RHO);

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
afterAll(() => setPhysicsEngine(null));

const engines: readonly (readonly [string, () => PhysicsEngine])[] = [
  ['MuJoCo', () => mujoco],
  ['reference engine', createReferencePhysics],
];

const cylinderParams = (extra: Record<string, unknown>): Record<string, unknown> => ({
  joint: 'j_h',
  boreMm: BORE * 1000,
  rodDiameterMm: ROD * 1000,
  strokeMm: 400,
  initialExtensionMm: 20,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: SUPPLY,
  orificeAreaMm2: 2,
  dischargeCoefficient: CD,
  oilDensityKgM3: RHO,
  bulkModulusPa: 1.2e9,
  deadVolumeCm3: 300,
  opening: 1,
  source: { name: 'DRV-V1 valve-mode closed forms', grade: 'A' },
  id: 'hc',
  ...extra,
});

/** A mass on a prismatic joint along X under a constant force `-loadN` (against +X; negative = pulling along +X) and one cylinder. */
function rig(params: Record<string, unknown>, loadN: number, joint: Record<string, unknown> = {}): CadDocument {
  return runSteps([
    { command: 'add_box', params: { size: [20, 20, 20], position: [0, 0, 10], anchor: 'center' }, as: 'geo' },
    { command: 'add_rigid_body', params: { entityIds: ['$geo'], id: 'b_h', massKg: MASS } },
    {
      command: 'add_body_joint',
      params: { kind: 'prismatic', child: 'b_h', parent: 'ground', anchor: [0, 0, 10], axis: [1, 0, 0], id: 'j_h', ...joint },
    },
    noGravity,
    { command: 'add_load_schedule', params: { joint: 'j_h', kind: 'force', constant: -loadN } },
    { command: 'add_hydraulic_cylinder', params: cylinderParams(params) },
  ]).doc;
}

interface Run {
  readonly hydraulics: Record<string, HydraulicRunData>;
  readonly ledger: LedgerData | undefined;
  readonly warnings: string[];
  readonly speed: number;
}
function simulate(doc: CadDocument, engine: PhysicsEngine, params: Record<string, unknown> = {}): Run {
  setPhysicsEngine(engine);
  const result = execute(doc, 'simulate_motion', { detail: 'drives', duration: 0.5, timestep: 2e-4, sampleRate: 500, ...params });
  const data = result.data as Record<string, unknown>;
  const velocity = (data['series'] as { jointVelocity: Record<string, number[]> }).jointVelocity['j_h'] ?? [];
  return {
    hydraulics: data['hydraulics'] as Record<string, HydraulicRunData>,
    ledger: data['ledger'] as LedgerData | undefined,
    warnings: data['warnings'] as string[],
    speed: velocity[velocity.length - 1] ?? Number.NaN,
  };
}

describe.each(engines)('leakage on %s: steady speed v = (c sqrt(ps - p) - C_leak p) / A at p = F / A', (_name, make) => {
  const loadN = 5000;
  const pressure = loadN / AREA;
  const leakLpm = 1;
  const leak = leakLpm * LPM_PER_MPA;
  const doc = (extra: Record<string, unknown>): CadDocument => rig({ initialPressurePa: pressure, ...extra }, loadN);

  it('settles at the closed-form speed within 0.5 % and books C_leak p² T as leakage loss', () => {
    const expected = (flowCoefficient(2) * Math.sqrt(SUPPLY - pressure) - leak * pressure) / AREA;
    const run = simulate(doc({ leakageLpmPerMPa: leakLpm }), make());
    expect(Math.abs(run.speed / expected - 1)).toBeLessThan(0.005);
    const energy = run.hydraulics['hc']?.energy;
    expect(Math.abs((energy?.leakageLossJ ?? Number.NaN) / (leak * pressure * pressure * 0.5) - 1)).toBeLessThan(0.01);
    expect(energy?.orificeLossJ).toBeGreaterThan(energy?.leakageLossJ ?? Number.POSITIVE_INFINITY);
    expect(run.warnings.join('|')).not.toMatch(/HYD_(CAVITATION|OVERPRESSURE)/);
  });

  it('without the field the run is the earlier one: leakage loss 0 and the speed of the unleaked closed form', () => {
    const expected = (flowCoefficient(2) * Math.sqrt(SUPPLY - pressure)) / AREA;
    const run = simulate(doc({}), make());
    expect(Math.abs(run.speed / expected - 1)).toBeLessThan(0.005);
    expect(run.hydraulics['hc']?.energy?.leakageLossJ).toBe(0);
  });
});

describe('the leakage ledger closes on MuJoCo', () => {
  it('through a start from rest with a leaking chamber (closure < 1e-3, the entries list hydraulic_input / orifice_loss / fluid_compression)', () => {
    const run = simulate(rig({ leakageLpmPerMPa: 2 }, 5000), mujoco, { duration: 0.3 });
    expect(run.ledger?.closure).toBe('pass');
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
    expect(run.hydraulics['hc']?.energy?.leakageLossJ).toBeGreaterThan(0);
  });
});

describe.each(engines)('relief valve on %s', (_name, make) => {
  const cracking = 1.2e7;
  const slopeLpm = 5;
  const kr = slopeLpm * LPM_PER_MPA;
  const relief = { crackingPressurePa: cracking, flowLpmPerMPa: slopeLpm };

  it('an overrunning load holds p = F / A above the cracking pressure and retracts at v = -(c sqrt(p - ps) + Kr (p - pc)) / A', () => {
    const loadN = 25000;
    const pressure = loadN / AREA;
    expect(pressure).toBeGreaterThan(cracking);
    const speed = -(flowCoefficient(2) * Math.sqrt(pressure - SUPPLY) + kr * (pressure - cracking)) / AREA;
    const doc = rig({ initialPressurePa: pressure, initialExtensionMm: 300, reliefValve: relief }, loadN, { initialVelocity: speed });
    const run = simulate(doc, make());
    expect(Math.abs(run.speed / speed - 1)).toBeLessThan(0.005);
    const data = run.hydraulics['hc'];
    expect(Math.abs((data?.final.pressurePa ?? Number.NaN) / pressure - 1)).toBeLessThan(0.005);
    const expectedLoss = kr * (pressure - cracking) * pressure * 0.5;
    expect(Math.abs((data?.energy?.reliefLossJ ?? Number.NaN) / expectedLoss - 1)).toBeLessThan(0.02);
    expect(data?.energy?.leakageLossJ).toBe(0);
    expect(run.warnings.join('|')).toMatch(/HYD_OVERPRESSURE.*relief valve cracks at 12\.00 MPa/);
  });

  it('a heavy moving mass driven into a nearly closed valve is held below pc + A v0 / Kr (the relief flow cannot exceed the piston displacement); without the valve the peak is higher', () => {
    const v0 = -1;
    const stiff = { crackingPressurePa: 8e6, flowLpmPerMPa: 50 };
    const closed = { opening: 0.01, initialExtensionMm: 200 };
    const peak = (extra: Record<string, unknown>): number =>
      simulate(rig({ ...closed, ...extra }, 0, { initialVelocity: v0 }), make(), { duration: 0.05, timestep: 1e-4, sampleRate: 2000 })
        .hydraulics['hc']?.peak.pressurePa ?? Number.NaN;
    const held = peak({ reliefValve: stiff });
    const free = peak({});
    expect(held).toBeGreaterThan(stiff.crackingPressurePa);
    expect(held).toBeLessThanOrEqual(stiff.crackingPressurePa + (AREA * -v0) / (stiff.flowLpmPerMPa * LPM_PER_MPA));
    expect(free).toBeGreaterThan(stiff.crackingPressurePa + (AREA * -v0) / (stiff.flowLpmPerMPa * LPM_PER_MPA));
  });
});

describe('the relief ledger closes on MuJoCo', () => {
  it('through a blocked-load spike through the relief valve (closure < 1e-3, relief loss part of orifice_loss)', () => {
    const doc = rig({ opening: 0.01, initialExtensionMm: 200, reliefValve: { crackingPressurePa: 8e6, flowLpmPerMPa: 50 } }, 0, {
      initialVelocity: -1,
    });
    const run = simulate(doc, mujoco, { duration: 0.1, timestep: 1e-4, sampleRate: 1000 });
    const energy = run.hydraulics['hc']?.energy;
    expect(energy?.reliefLossJ).toBeGreaterThan(1);
    expect(energy?.orificeLossJ).toBeGreaterThanOrEqual(energy?.reliefLossJ ?? Number.POSITIVE_INFINITY);
    expect(run.ledger?.closure).toBe('pass');
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
  });
});

describe.each(engines)('meter-out on %s', (_name, make) => {
  const ANNULUS = AREA - circleArea(ROD);
  /** Closed form of the steady state: p = (A_in ps - s F) / A_out in the outlet chamber, v = s c sqrt(p) / A_out along +X; F = loadN against +X, s = +1 extend / -1 retract. */
  function steady(direction: 'extend' | 'retract', loadN: number): { pressure: number; speed: number } {
    const [sign, areaIn, areaOut] = direction === 'extend' ? [1, AREA, ANNULUS] : [-1, ANNULUS, AREA];
    const pressure = (areaIn * SUPPLY - sign * loadN) / areaOut;
    return { pressure, speed: (sign * flowCoefficient(2) * Math.sqrt(pressure)) / areaOut };
  }
  const meterOut = (direction: 'extend' | 'retract', loadN: number, extra: Record<string, unknown> = {}): CadDocument => {
    const { pressure, speed } = steady(direction, loadN);
    return rig(
      {
        circuit: 'meter_out',
        returnDeadVolumeCm3: 300,
        direction,
        initialPressurePa: pressure,
        initialExtensionMm: direction === 'extend' ? 20 : 300,
        ...extra,
      },
      loadN,
      { initialVelocity: speed },
    );
  };

  it.each([
    ['extend', 5000],
    ['extend', -4000],
    ['retract', -5000],
  ] as const)('%s against %i N settles at the orifice equation of the outlet side within 0.5 % and never cavitates', (direction, loadN) => {
    const expected = steady(direction, loadN);
    const run = simulate(meterOut(direction, loadN), make());
    expect(Math.abs(run.speed / expected.speed - 1)).toBeLessThan(0.005);
    const data = run.hydraulics['hc'];
    expect(data?.circuit).toBe('meter_out');
    expect(Math.abs((data?.final.pressurePa ?? Number.NaN) / expected.pressure - 1)).toBeLessThan(0.005);
    expect(data?.cavitatedSteps).toBe(0);
    expect(Math.abs((data?.final.forceN ?? Number.NaN) / loadN - 1)).toBeLessThan(0.005);
  });

  it('the overrunning load that makes meter-in cavitate is held by meter-out (same valve, same load)', () => {
    const inDoc = rig({ initialPressurePa: 0 }, -4000);
    const outDoc = meterOut('extend', -4000);
    expect(simulate(inDoc, make(), { duration: 0.3 }).hydraulics['hc']?.cavitatedSteps).toBeGreaterThan(0);
    const out = simulate(outDoc, make(), { duration: 0.3 });
    expect(out.hydraulics['hc']?.cavitatedSteps).toBe(0);
    // the outlet chamber holds the load: its pressure is above the supply by the area ratio and the aiding force
    expect(out.hydraulics['hc']?.final.pressurePa).toBeGreaterThan(SUPPLY);
  });

  it('a relief valve on the outlet chamber caps the overrunning pressure', () => {
    const relief = { crackingPressurePa: 1.2e7, flowLpmPerMPa: 20 };
    const run = simulate(meterOut('extend', -4000, { reliefValve: relief }), make(), { duration: 0.3 });
    expect(run.hydraulics['hc']?.energy?.reliefLossJ).toBeGreaterThan(0);
    expect(run.hydraulics['hc']?.final.pressurePa).toBeLessThan(steady('extend', -4000).pressure);
  });
});

describe('the meter-out ledger and step budget', () => {
  it('the ledger closes on MuJoCo for an overrunning load starting from rest (the supply takes oil back: hydraulic_input is the work done through the piston)', () => {
    const run = simulate(rig({ circuit: 'meter_out', returnDeadVolumeCm3: 300 }, -4000), mujoco, { duration: 0.3 });
    expect(run.ledger?.closure).toBe('pass');
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
    const energy = run.hydraulics['hc']?.energy;
    expect(energy?.supplyJ).toBeGreaterThan(0);
    expect(energy?.orificeLossJ).toBeGreaterThan(0);
  });

  it('the step budget uses the outlet chamber: a small returnDeadVolumeCm3 is refused with a hint naming it', () => {
    setPhysicsEngine(createReferencePhysics());
    const result = execute(rig({ circuit: 'meter_out', returnDeadVolumeCm3: 0.5 }, 5000), 'simulate_motion', {
      duration: 0.1,
      timestep: 2e-4,
    });
    expect(result.summary).toMatch(/DRV_STEP_TOO_COARSE.*returnDeadVolumeCm3/);
  });
});

describe.each(engines)('regenerative extension on %s', (_name, make) => {
  const ROD_AREA = circleArea(ROD);
  const regen = (loadN: number, extra: Record<string, unknown> = {}): CadDocument => {
    const pressure = loadN / ROD_AREA;
    const speed = (flowCoefficient(2) * Math.sqrt(SUPPLY - pressure)) / ROD_AREA;
    return rig({ circuit: 'regenerative', returnDeadVolumeCm3: 300, initialPressurePa: pressure, ...extra }, loadN, {
      initialVelocity: speed,
    });
  };

  it('settles at v = c sqrt(ps - p) / A_rod with p = F / A_rod within 0.5 % (50 mm / 22 mm, 2 kN: 5.262 MPa, 0.344 m/s)', () => {
    const loadN = 2000;
    const pressure = loadN / ROD_AREA;
    const expected = (flowCoefficient(2) * Math.sqrt(SUPPLY - pressure)) / ROD_AREA;
    const run = simulate(regen(loadN), make());
    expect(Math.abs(run.speed / expected - 1)).toBeLessThan(0.005);
    const data = run.hydraulics['hc'];
    expect(data?.circuit).toBe('regenerative');
    expect(Math.abs((data?.final.pressurePa ?? Number.NaN) / pressure - 1)).toBeLessThan(0.005);
    expect(Math.abs((data?.final.forceN ?? Number.NaN) / loadN - 1)).toBeLessThan(0.005);
    expect(data?.cavitatedSteps).toBe(0);
  });

  it('at the same chamber pressure and valve flow it extends A_cap / A_rod times faster than the plain meter-in cylinder', () => {
    const loadN = 2000;
    const pressure = loadN / ROD_AREA;
    const plainLoad = pressure * AREA;
    const plainSpeed = (flowCoefficient(2) * Math.sqrt(SUPPLY - pressure)) / AREA;
    const plain = simulate(rig({ initialPressurePa: pressure }, plainLoad, { initialVelocity: plainSpeed }), make());
    const joined = simulate(regen(loadN), make());
    expect(Math.abs(joined.speed / plain.speed / (AREA / ROD_AREA) - 1)).toBeLessThan(0.005);
  });

  it('the ledger closes on MuJoCo from rest (supply = orifice loss + compression + piston work)', () => {
    const run = simulate(rig({ circuit: 'regenerative', returnDeadVolumeCm3: 300 }, 1500), mujoco, { duration: 0.2 });
    expect(run.ledger?.closure).toBe('pass');
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
  });
});

describe('the regenerative step budget', () => {
  it('uses the rod area on the joined volume: a step the cap-area frequency would accept is refused when the rod area and smallest volume give omega dt > 0.1', () => {
    setPhysicsEngine(createReferencePhysics());
    // joined volume 3 cm³ + 1 cm³ + A_ann x 0.4 m (633 cm³): omega = sqrt(beta A_rod² / (V m)) on 120 kg
    const rodArea = circleArea(ROD);
    const omega = Math.sqrt((1.2e9 * rodArea * rodArea) / ((3e-6 + 1e-6 + (AREA - rodArea) * 0.4) * MASS));
    const coarse = execute(rig({ circuit: 'regenerative', deadVolumeCm3: 3, returnDeadVolumeCm3: 1 }, 1500), 'simulate_motion', {
      duration: 0.05,
      timestep: 0.2 / omega,
    });
    expect(coarse.summary).toMatch(/DRV_STEP_TOO_COARSE/);
    const fine = execute(rig({ circuit: 'regenerative', deadVolumeCm3: 3, returnDeadVolumeCm3: 1 }, 1500), 'simulate_motion', {
      duration: 0.05,
      timestep: 0.05 / omega,
    });
    expect(fine.summary).not.toMatch(/DRV_STEP_TOO_COARSE/);
  });
});
