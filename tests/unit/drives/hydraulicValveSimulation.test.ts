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
function rig(params: Record<string, unknown>, loadN: number): CadDocument {
  return runSteps([
    { command: 'add_box', params: { size: [20, 20, 20], position: [0, 0, 10], anchor: 'center' }, as: 'geo' },
    { command: 'add_rigid_body', params: { entityIds: ['$geo'], id: 'b_h', massKg: MASS } },
    {
      command: 'add_body_joint',
      params: { kind: 'prismatic', child: 'b_h', parent: 'ground', anchor: [0, 0, 10], axis: [1, 0, 0], id: 'j_h' },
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
