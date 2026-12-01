/** Piston-seal leakage, supply check valve and pump flow limit of the hydraulic cylinder run by simulate_motion (PHY-23 DRV-V1, 13.51): closed forms on MuJoCo and the reference engine. */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine, type PhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { circleArea } from '@dynamics/sim/hydraulic/hydraulicLaws';
import type { HydraulicRunData } from '@dynamics/sim/hydraulic/report';
import { noGravity, runSteps } from './fixtures';

const SUPPLY = 1e7;
const BORE = 0.05;
const ROD = 0.022;
const CD = 0.62;
const RHO = 850;
const MASS = 120;
const A_CAP = circleArea(BORE);
const A_ANN = A_CAP - circleArea(ROD);
const LPM_PER_MPA = 1e-3 / 60 / 1e6;
const LPM = 1e-3 / 60;
const flowCoefficient = (mm2: number): number => CD * mm2 * 1e-6 * Math.sqrt(2 / RHO);
const DURATION = 0.5;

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
  initialExtensionMm: 100,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: SUPPLY,
  orificeAreaMm2: 2,
  dischargeCoefficient: CD,
  oilDensityKgM3: RHO,
  bulkModulusPa: 1.2e9,
  deadVolumeCm3: 300,
  opening: 1,
  source: { name: 'DRV-V1 seal / check / pump closed forms', grade: 'A' },
  id: 'hc',
  ...extra,
});

/** A mass on a prismatic joint along X under a constant force `-loadN` (against +X) and one cylinder. */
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
  readonly data: HydraulicRunData;
  readonly all: Record<string, HydraulicRunData>;
  readonly speed: number;
}
function simulate(doc: CadDocument, engine: PhysicsEngine): Run {
  setPhysicsEngine(engine);
  const result = execute(doc, 'simulate_motion', { detail: 'drives', duration: DURATION, timestep: 2e-4, sampleRate: 500 });
  const data = result.data as Record<string, unknown>;
  const velocity = (data['series'] as { jointVelocity: Record<string, number[]> }).jointVelocity['j_h'] ?? [];
  const all = data['hydraulics'] as Record<string, HydraulicRunData>;
  return { data: all['hc'] as HydraulicRunData, all, speed: velocity[velocity.length - 1] ?? Number.NaN };
}
const near = (value: number, expected: number, tolerance: number): void => expect(Math.abs(value / expected - 1)).toBeLessThan(tolerance);

describe.each(engines)('piston-seal creep of a blocked meter-out cylinder on %s', (_name, make) => {
  const loadN = 5000;
  const pOut = (A_CAP * SUPPLY - loadN) / A_ANN;
  const seal = 1;
  const q = seal * LPM_PER_MPA * (SUPPLY - pOut);
  const blocked = {
    circuit: 'meter_out',
    returnDeadVolumeCm3: 120,
    orificeAreaMm2: 1e-9,
    initialPressurePa: pOut,
    pistonSealLeakageLpmPerMPa: seal,
  };

  it('creeps back at v = Q / A_out, holds p = (A_in ps - F) / A_out, books G dp² T and the supply oil Q (A_out - A_in) / A_out', () => {
    const run = simulate(rig(blocked, loadN), make());
    // the piston starts at rest: the chamber rings once about the creep line, so the travel (not the last speed) is compared
    near((100e-3 - run.data.final.extensionM) / ((q / A_ANN) * DURATION), 1, 0.01);
    near(run.data.final.pressurePa, pOut, 1e-3);
    near(run.data.series?.sealFlowM3s?.at(-1) ?? Number.NaN, q, 0.01);
    const energy = run.data.energy;
    near(energy?.sealLossJ ?? Number.NaN, q * (SUPPLY - pOut) * DURATION, 0.01);
    near(energy?.supplyJ ?? Number.NaN, (SUPPLY * q * (A_ANN - A_CAP) * DURATION) / A_ANN, 0.01);
    expect(energy?.orificeLossJ).toBeGreaterThanOrEqual(energy?.sealLossJ ?? Number.POSITIVE_INFINITY);
  });

  it('a conductance of 0 holds the blocked cylinder in place and keeps the key out of the report', () => {
    const run = simulate(rig({ ...blocked, pistonSealLeakageLpmPerMPa: 0 }, loadN), make());
    expect(Math.abs(run.data.final.extensionM - 100e-3)).toBeLessThan(1e-6);
    expect(run.data.energy).not.toHaveProperty('sealLossJ');
    expect(run.data.series).not.toHaveProperty('sealFlowM3s');
  });
});

describe.each(engines)('supply check valve on %s: an overrunning load does not drive oil back', (_name, make) => {
  const loadN = 25000;
  const pressure = loadN / A_CAP;
  const leakLpm = 0.1;
  const open = { initialPressurePa: pressure, leakageLpmPerMPa: leakLpm };

  it('holds apart from leakage: travel = C_leak p T / A, no supply energy; without the check it retracts through the valve', () => {
    expect(pressure).toBeGreaterThan(SUPPLY);
    const held = simulate(rig({ ...open, supplyCheckValve: { crackingPressurePa: 0 } }, loadN), make());
    near((100e-3 - held.data.final.extensionM) / ((leakLpm * LPM_PER_MPA * pressure * DURATION) / A_CAP), 1, 0.01);
    expect(Math.abs(held.data.energy?.supplyJ ?? Number.NaN)).toBeLessThan(1e-9);
    expect(held.data.peak.flowM3s).toBe(0);
    const free = simulate(rig(open, loadN), make());
    expect(free.data.final.extensionM).toBeLessThan(held.data.final.extensionM - 0.02);
    expect(free.data.peak.flowM3s).toBeGreaterThan(1e-5);
  });

  it('a forward run differs only by the cracking drop: the steady speed is c sqrt(ps - pk - p) / A', () => {
    const forward = 5000 / A_CAP;
    const crack = 5e5;
    const run = simulate(rig({ initialPressurePa: forward, supplyCheckValve: { crackingPressurePa: crack } }, 5000), make());
    near(run.speed, (flowCoefficient(2) * Math.sqrt(SUPPLY - crack - forward)) / A_CAP, 0.005);
  });
});

describe.each(engines)('pump flow limit on %s', (_name, make) => {
  const loadN = 5000;
  const pressure = loadN / A_CAP;
  const wide = { orificeAreaMm2: 6, initialPressurePa: pressure };

  it('saturates the extension speed at Qmax / A_cap, the pump runs at p + (Qmax / c)² and books p_sys Qmax T', () => {
    const qMax = 12 * LPM;
    expect(flowCoefficient(6) * Math.sqrt(SUPPLY - pressure)).toBeGreaterThan(qMax);
    const free = simulate(rig(wide, loadN), make());
    expect(free.speed * A_CAP).toBeGreaterThan(1.5 * qMax);
    const run = simulate(rig({ ...wide, pumpFlowLimitLpm: 12 }, loadN), make());
    // a constant flow source has no damping: the chamber rings about Qmax / A, so the travel (not the last speed) is compared; it lags Qmax T / A by the start-up v0 / omega, about 1 / (omega T) = 0.7 % at omega ~ 300 rad/s, hence 1 %
    near((run.data.final.extensionM - 100e-3) / ((qMax / A_CAP) * DURATION), 1, 0.01);
    const pumpPressure = pressure + (qMax / flowCoefficient(6)) ** 2;
    expect(pumpPressure).toBeLessThan(SUPPLY);
    near(run.data.energy?.supplyJ ?? Number.NaN, pumpPressure * qMax * DURATION, 0.01);
    expect(run.data.energy?.pumpReliefLossJ).toBe(0);
  });

  it('a valve passing less than Qmax is the unlimited run, and the pump books ps Qmax T with the surplus over its relief', () => {
    const qMax = 60 * LPM;
    const demand = flowCoefficient(6) * Math.sqrt(SUPPLY - pressure);
    const run = simulate(rig({ ...wide, pumpFlowLimitLpm: 60 }, loadN), make());
    near(run.speed, demand / A_CAP, 0.005);
    const energy = run.data.energy;
    near(energy?.supplyJ ?? Number.NaN, SUPPLY * qMax * DURATION, 0.01);
    near(energy?.pumpReliefLossJ ?? Number.NaN, SUPPLY * (qMax - demand) * DURATION, 0.01);
    expect(energy?.orificeLossJ).toBeGreaterThan(energy?.pumpReliefLossJ ?? Number.POSITIVE_INFINITY);
  });
});

describe('the defaults are the earlier runs, bit for bit', () => {
  const A_ROD_PRESSURE = 2000 / (A_CAP - A_ANN);
  const documents: Record<string, readonly [Record<string, unknown>, number]> = {
    meterInLeakage: [{ initialPressurePa: 5000 / A_CAP, leakageLpmPerMPa: 0.5 }, 5000],
    meterOutRelief: [
      {
        circuit: 'meter_out',
        returnDeadVolumeCm3: 120,
        initialPressurePa: 5e6,
        leakageLpmPerMPa: 0.5,
        reliefValve: { crackingPressurePa: 1.2e7, flowLpmPerMPa: 5 },
      },
      5000,
    ],
    regenerative: [{ circuit: 'regenerative', returnDeadVolumeCm3: 80, initialPressurePa: A_ROD_PRESSURE }, 2000],
    cavitatingPull: [{ orificeAreaMm2: 1 }, -8000],
  };
  const digest = (extra: Record<string, unknown>): string => {
    const hash = createHash('sha256');
    for (const [params, loadN] of Object.values(documents))
      hash.update(JSON.stringify(simulate(rig({ ...params, ...extra }, loadN), createReferencePhysics()).all));
    return hash.digest('hex').slice(0, 16);
  };

  it('the pulling load cavitates, a seal conductance of 0 equals the absent field, and the digest is the one of the code before the fields', () => {
    const [params, loadN] = documents['cavitatingPull'] ?? [{}, 0];
    expect(simulate(rig(params, loadN), createReferencePhysics()).data.cavitatedSteps).toBeGreaterThan(0);
    const plain = digest({});
    expect(digest({ pistonSealLeakageLpmPerMPa: 0 })).toBe(plain);
    // recomputed on 5bdd29fc7 (the commit before the fields) by running this test with chamber.ts, block.ts and report.ts redirected to that commit's files (vite resolveId plugin)
    expect(plain).toBe('4505094aeef6f787');
  });
});
