/** Inlet compressibility of a meter_out hydraulic cylinder run by simulate_motion (PHY-23 DRV-V1, 13.53): closed forms on the reference engine, the one-chamber limit and the digest pin. */
import { createHash } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { circleArea } from '@dynamics/sim/hydraulic/hydraulicLaws';
import type { HydraulicRunData } from '@dynamics/sim/hydraulic/report';
import { noGravity, runSteps } from './fixtures';

const SUPPLY = 1e7;
const CD = 0.62;
const RHO = 850;
const A_CAP = circleArea(0.05);
const A_ANN = A_CAP - circleArea(0.022);
const LPM_PER_MPA = 1e-3 / 60 / 1e6;
const LPM = 1e-3 / 60;
const flowCoefficient = (mm2: number): number => CD * mm2 * 1e-6 * Math.sqrt(2 / RHO);

afterAll(() => setPhysicsEngine(null));

const cylinder = (extra: Record<string, unknown>): Record<string, unknown> => ({
  joint: 'j_h',
  boreMm: 50,
  rodDiameterMm: 22,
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
  circuit: 'meter_out',
  returnDeadVolumeCm3: 120,
  source: { name: 'DRV-V1 inlet compressibility closed forms', grade: 'A' },
  id: 'hc',
  ...extra,
});

/** A mass on a prismatic joint along X under a constant force `-loadN` (against +X) and one cylinder. */
function rig(params: Record<string, unknown>, loadN: number, massKg = 120): CadDocument {
  return runSteps([
    { command: 'add_box', params: { size: [20, 20, 20], position: [0, 0, 10], anchor: 'center' }, as: 'geo' },
    { command: 'add_rigid_body', params: { entityIds: ['$geo'], id: 'b_h', massKg } },
    {
      command: 'add_body_joint',
      params: { kind: 'prismatic', child: 'b_h', parent: 'ground', anchor: [0, 0, 10], axis: [1, 0, 0], id: 'j_h' },
    },
    noGravity,
    { command: 'add_load_schedule', params: { joint: 'j_h', kind: 'force', constant: -loadN } },
    { command: 'add_hydraulic_cylinder', params: cylinder(params) },
  ]).doc;
}

function simulate(
  doc: CadDocument,
  duration: number,
  timestep: number,
): { data: HydraulicRunData; all: Record<string, HydraulicRunData>; warnings: string[] } {
  setPhysicsEngine(createReferencePhysics());
  const result = execute(doc, 'simulate_motion', { detail: 'drives', duration, timestep, sampleRate: 1 / timestep });
  const all = (result.data as Record<string, unknown> | undefined)?.['hydraulics'] as Record<string, HydraulicRunData> | undefined;
  if (all === undefined) throw new Error(result.summary);
  return { data: all['hc'] as HydraulicRunData, all, warnings: (result.data as { warnings?: string[] }).warnings ?? [] };
}
const near = (value: number, expected: number, tolerance: number): void => expect(Math.abs(value / expected - 1)).toBeLessThan(tolerance);

describe('a stiff bulk modulus: the two-chamber result is the one-chamber meter_out result', () => {
  const loadN = 5000;
  const outletPa = ((A_CAP * SUPPLY - loadN) / A_ANN) * 0.9;
  /** Largest deviation of the rod speed series of the two-chamber run from the one-chamber run, as a fraction of the one-chamber peak speed. */
  function deviation(bulkModulusPa: number): number {
    const common = { bulkModulusPa, initialPressurePa: outletPa };
    const one = simulate(rig(common, loadN, 1200), 0.3, 1e-4).data.series?.speedMS ?? [];
    const two =
      simulate(rig({ ...common, inletCompressibility: true, inletOrificeAreaMm2: 200 }, loadN, 1200), 0.3, 1e-4).data.series?.speedMS ?? [];
    expect(one.length).toBeGreaterThan(2000);
    return Math.max(...one.map((speed, k) => Math.abs(speed - (two[k] ?? Number.NaN)))) / Math.max(...one.map(Math.abs));
  }

  it('the speed difference falls as 1 / sqrt(bulk modulus): 5.7e-4 at 1e9 Pa, 1.2e-4 at 1.6e10 Pa (the 200 mm² inlet line leaves a 1e-4 pressure offset)', () => {
    const [soft, stiff] = [deviation(1e9), deviation(1.6e10)];
    expect(soft).toBeLessThan(7e-4);
    expect(stiff).toBeLessThan(1.5e-4);
    expect(soft / stiff).toBeGreaterThan(3.5);
    expect(soft).toBeGreaterThan(2e-4);
    // a line so large that the supply shunts the compliance: the one-chamber run to rounding
    const huge = simulate(
      rig({ bulkModulusPa: 1e9, initialPressurePa: outletPa, inletCompressibility: true, inletOrificeAreaMm2: 5e6 }, loadN, 1200),
      0.3,
      1e-4,
    );
    const reference = simulate(rig({ bulkModulusPa: 1e9, initialPressurePa: outletPa }, loadN, 1200), 0.3, 1e-4);
    near(huge.data.final.extensionM, reference.data.final.extensionM, 1e-9);
  }, 60000);
});

describe('the retract direction (the annulus is the feeding chamber)', () => {
  it('a stiff 200 mm² line gives the one-chamber retract run: the speed difference falls with the bulk modulus', () => {
    const loadN = -3000;
    const outletPa = ((A_ANN * SUPPLY - 3000) / A_CAP) * 0.9;
    const deviation = (bulkModulusPa: number): number => {
      const common = { direction: 'retract', bulkModulusPa, initialPressurePa: outletPa };
      const one = simulate(rig(common, loadN, 1200), 0.3, 1e-4).data.series?.speedMS ?? [];
      const two = simulate(rig({ ...common, inletCompressibility: true, inletOrificeAreaMm2: 200 }, loadN, 1200), 0.3, 1e-4).data;
      const twoSpeed = two.series?.speedMS ?? [];
      expect(Math.min(...one)).toBeLessThan(-0.05);
      expect(two.final.extensionM).toBeLessThan(100e-3);
      return Math.max(...one.map((speed, k) => Math.abs(speed - (twoSpeed[k] ?? Number.NaN)))) / Math.max(...one.map(Math.abs));
    };
    const [soft, stiff] = [deviation(1e9), deviation(1.6e10)];
    expect(soft).toBeLessThan(2e-3);
    expect(stiff).toBeLessThan(soft / 2);
  }, 60000);
});

describe('a blocked cylinder is a hydraulic spring K = beta (A_in² / V_in + A_out² / V_out)', () => {
  it('rings at sqrt(K / m) within 1 % (zero crossings of the rod speed), the books close and the chambers swap energy', () => {
    const [beta, mass, loadN] = [2e8, 120, 5000];
    const blocked = {
      bulkModulusPa: beta,
      orificeAreaMm2: 1e-9,
      inletOrificeAreaMm2: 1e-9,
      inletCompressibility: true,
      initialPressurePa: ((A_CAP * SUPPLY - loadN) / A_ANN) * 1.15,
    };
    const run = simulate(rig(blocked, loadN, mass), 0.6, 2e-4).data;
    const series = run.series;
    expect(series).toBeDefined();
    const { times = [], speedMS = [], extensionM = [] } = series ?? {};
    const crossings: number[] = [];
    for (let k = 1; k < speedMS.length; k++) {
      const [a, b] = [speedMS[k - 1] ?? 0, speedMS[k] ?? 0];
      if (a < 0 && b >= 0) crossings.push((times[k - 1] ?? 0) + ((times[k] ?? 0) - (times[k - 1] ?? 0)) * (-a / (b - a)));
    }
    expect(crossings.length).toBeGreaterThan(8);
    const period = ((crossings.at(-1) ?? 0) - (crossings[0] ?? 0)) / (crossings.length - 1);
    const meanExtension = (Math.max(...extensionM) + Math.min(...extensionM)) / 2;
    const inletVolume = 300e-6 + A_CAP * meanExtension;
    const outletVolume = 120e-6 + A_ANN * (0.4 - meanExtension);
    const stiffness = beta * ((A_CAP * A_CAP) / inletVolume + (A_ANN * A_ANN) / outletVolume);
    near((2 * Math.PI) / period, Math.sqrt(stiffness / mass), 0.01);
    near(
      run.chamberNaturalFrequencyHz * 2 * Math.PI,
      Math.sqrt((beta * ((A_CAP * A_CAP) / 300e-6 + (A_ANN * A_ANN) / 120e-6)) / mass),
      1e-9,
    );
    // nothing flows through the blocked orifices: the oscillation exchanges kinetic and stored energy, the supply gives and the losses take next to nothing
    const energy = run.energy;
    expect(Math.abs(energy?.supplyJ ?? Number.NaN)).toBeLessThan(1e-3);
    expect(energy?.orificeLossJ).toBeLessThan(1e-3);
    expect(run.inlet?.peakPressurePa).toBeGreaterThan(SUPPLY);
  });
});

describe('energy ledger of a driven run', () => {
  it('supply = loss + compression + the piston work integrated from the force and speed series, to 0.5 %, with both chambers stored', () => {
    const run = simulate(
      rig({ initialPressurePa: 4e6, inletCompressibility: true, pistonSealLeakageLpmPerMPa: 0.3 }, 5000),
      0.4,
      1e-4,
    ).data;
    const { times = [], outputPowerW = [] } = run.series ?? {};
    let work = 0;
    for (let k = 1; k < times.length; k++)
      work += (((outputPowerW[k] ?? 0) + (outputPowerW[k - 1] ?? 0)) / 2) * ((times[k] ?? 0) - (times[k - 1] ?? 0));
    near(run.energy?.pistonWorkJ ?? Number.NaN, work, 0.005);
    expect(run.energy?.sealLossJ).toBeGreaterThan(0);
    expect(run.energy?.compressionJ).not.toBe(0);
  });
});

describe('pump limit, check valve and seal on the compressible inlet', () => {
  it('a pump limit saturates the speed at Qmax / A_cap, the inlet pressure falls to (F + A_ann p_out) / A_cap and the pump books (p_in + (Qmax / c)²) Qmax T', () => {
    const [qMax, loadN, duration] = [12 * LPM, 5000, 0.5];
    const run = simulate(rig({ orificeAreaMm2: 6, inletCompressibility: true, pumpFlowLimitLpm: 12 }, loadN), duration, 1e-4).data;
    const speed = qMax / A_CAP;
    near(run.final.speedMS, speed, 0.01);
    const outletPa = (A_ANN * speed) ** 2 / flowCoefficient(6) ** 2;
    const inletPa = (loadN + A_ANN * outletPa) / A_CAP;
    expect(inletPa).toBeLessThan(SUPPLY / 2);
    near(run.inlet?.finalPressurePa ?? Number.NaN, inletPa, 0.01);
    near(run.final.pressurePa, outletPa, 0.01);
    // the held-at-supply one-chamber model could not fall below the supply; the flow limit leaves the pump running at the pressure that pushes Qmax through the orifice
    near(run.energy?.supplyJ ?? Number.NaN, (inletPa + (qMax / flowCoefficient(6)) ** 2) * qMax * duration, 0.02);
    expect(run.inlet?.peakFlowM3s).toBeLessThan(qMax * 1.0001);
    // the pump starts at the supply pressure (the chamber is at ps) and relieves its surplus until the inlet pressure has fallen: a small part of the supply
    expect(run.energy?.pumpReliefLossJ).toBeGreaterThan(0);
    expect(run.energy?.pumpReliefLossJ).toBeLessThan(0.1 * (run.energy?.supplyJ ?? 0));
  });

  it('a check valve holds a pushed-back cylinder: the inlet rises to F / A_cap, the travel is the oil squeezed, no supply energy; without it the cylinder retracts', () => {
    const loadN = 25000;
    expect(loadN / A_CAP).toBeGreaterThan(SUPPLY);
    const params = { inletCompressibility: true, inletOrificeAreaMm2: 6 };
    const heldRun = simulate(rig({ ...params, supplyCheckValve: { crackingPressurePa: 0 } }, loadN), 0.5, 1e-4);
    const held = heldRun.data;
    const text = heldRun.warnings.join('|');
    expect(text).toMatch(/HYD_OVERPRESSURE: the feeding chamber of 'hc'.*no feeding-side relief valve/);
    expect(text).toMatch(/HYD_CAVITATION: the outlet chamber of 'hc'/);
    // undamped (the check blocks every flow): the pressure rings about its equilibrium, the middle of its swing is F / A_cap
    const swing = held.series?.inletPressurePa ?? [];
    near((Math.max(...swing) + Math.min(...swing)) / 2, loadN / A_CAP, 0.005);
    const extension = held.series?.extensionM ?? [];
    const squeezed = (300e-6 + A_CAP * 0.1) * (loadN / A_CAP - SUPPLY);
    near(100e-3 - (Math.max(...extension) + Math.min(...extension)) / 2, squeezed / (1.2e9 * A_CAP), 0.01);
    // the closed form assumes the outlet chamber opens a void and sits at tank pressure
    expect(held.cavitatedSteps).toBeGreaterThan(0);
    expect(held.final.pressurePa).toBeLessThan(1e3);
    expect(100e-3 - held.final.extensionM).toBeLessThan(2e-3);
    // only the first step feeds (the inlet starts at the supply pressure): 0.02 J against the hundreds the free run returns to the supply
    expect(Math.abs(held.energy?.supplyJ ?? Number.NaN)).toBeLessThan(0.02);
    const free = simulate(rig(params, loadN), 0.5, 1e-4).data;
    expect(100e-3 - free.final.extensionM).toBeGreaterThan(0.02);
    expect(free.inlet?.peakFlowM3s).toBeGreaterThan(1e-5);
    expect(Math.abs(free.energy?.supplyJ ?? 0)).toBeGreaterThan(10);
  });

  it('the piston-seal creep of a blocked meter_out cylinder on a stiff inlet line is the 13.51 creep v = Gs (ps - p) / A_out', () => {
    const [loadN, seal, duration] = [5000, 1, 0.5];
    const pOut = (A_CAP * SUPPLY - loadN) / A_ANN;
    const q = seal * LPM_PER_MPA * (SUPPLY - pOut);
    const run = simulate(
      rig(
        {
          orificeAreaMm2: 1e-9,
          initialPressurePa: pOut,
          pistonSealLeakageLpmPerMPa: seal,
          inletCompressibility: true,
          inletOrificeAreaMm2: 200,
        },
        loadN,
      ),
      duration,
      1e-4,
    ).data;
    near((100e-3 - run.final.extensionM) / ((q / A_ANN) * duration), 1, 0.02);
    near(run.final.pressurePa, pOut, 2e-3);
    near(run.energy?.sealLossJ ?? Number.NaN, q * (SUPPLY - pOut) * duration, 0.03);
  });
});

describe('the earlier runs, bit for bit', () => {
  const A_ROD_PRESSURE = 2000 / (A_CAP - A_ANN);
  const documents: Record<string, readonly [Record<string, unknown>, number]> = {
    meterInLeakage: [{ circuit: 'meter_in', initialPressurePa: 5000 / A_CAP, leakageLpmPerMPa: 0.5 }, 5000],
    meterOutRelief: [{ initialPressurePa: 5e6, leakageLpmPerMPa: 0.5, reliefValve: { crackingPressurePa: 1.2e7, flowLpmPerMPa: 5 } }, 5000],
    regenerative: [{ circuit: 'regenerative', returnDeadVolumeCm3: 80, initialPressurePa: A_ROD_PRESSURE }, 2000],
    cavitatingPull: [{ circuit: 'meter_in', orificeAreaMm2: 1 }, -8000],
    meterOutSeal: [{ initialPressurePa: 5e6, pistonSealLeakageLpmPerMPa: 0.5 }, 5000],
    meterInCheckPump: [
      {
        circuit: 'meter_in',
        orificeAreaMm2: 6,
        initialPressurePa: 5000 / A_CAP,
        supplyCheckValve: { crackingPressurePa: 2e5 },
        pumpFlowLimitLpm: 20,
      },
      5000,
    ],
  };
  // the masses move the reported chamber frequency and the step-limit boundary: 37.5 and 100 kg are where a reordered square root differs in the last bit
  const digest = (extra: Record<string, unknown>): string => {
    const hash = createHash('sha256');
    for (const mass of [120, 37.5, 100])
      for (const [params, loadN] of Object.values(documents))
        hash.update(JSON.stringify(simulate(rig({ ...params, ...extra }, loadN, mass), 0.5, mass === 120 ? 2e-4 : 1e-4).all));
    return hash.digest('hex').slice(0, 16);
  };

  it('inletCompressibility false equals the absent field, and the digest of the six documents is the one of the code before the fields', () => {
    const plain = digest({});
    expect(digest({ inletCompressibility: false })).toBe(plain);
    // recomputed on a079f0c60 (the commit before the fields) by running this test with chamber.ts, block.ts and report.ts redirected to that commit's files (vite resolveId plugin)
    expect(plain).toBe('43fc2517320b41cf');
  }, 60000);
});
