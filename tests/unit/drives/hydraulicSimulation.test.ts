/** Hydraulic cylinder as document data run by simulate_motion (PHY-23 DRV-V1, VC-DRV-28): steady speed, chamber dynamics, energy books, MuJoCo against the reference engine. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine, type PhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { circleArea, linearised, steadyState, type HydraulicSpec } from '@dynamics/sim/hydraulic/hydraulicLaws';
import type { HydraulicRunData } from '@dynamics/sim/hydraulic/report';
import type { LedgerData } from '@dynamics/sim/ledger';
import { dynamicsOf, withDynamics } from '@dynamics/commands/bodies';
import { MAXON_SHEET, MAXON_SOURCE, noGravity, runSteps, section, spinner } from './fixtures';

interface Reference {
  supplyPa: number;
  boreM: number;
  cd: number;
  valveAreaM2: number;
  densityKgM3: number;
  loadN: number;
  capPressurePa: number;
  speedMS: number;
}
const reference = section<Reference>('hydraulic');
const AREA = circleArea(reference.boreM);
const MASS = 120;
const BULK = 1.2e9;
const DEAD_CM3 = 300;

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
afterAll(() => setPhysicsEngine(null));

const cylinderParams = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  joint: 'j_h',
  boreMm: reference.boreM * 1000,
  rodDiameterMm: 22,
  strokeMm: 200,
  initialExtensionMm: 20,
  extendsAlong: 'positive',
  direction: 'extend',
  supplyPressurePa: reference.supplyPa,
  orificeAreaMm2: reference.valveAreaM2 * 1e6,
  dischargeCoefficient: reference.cd,
  oilDensityKgM3: reference.densityKgM3,
  bulkModulusPa: BULK,
  deadVolumeCm3: DEAD_CM3,
  opening: 1,
  initialPressurePa: reference.capPressurePa,
  source: { name: 'VC-DRV-28 generator', grade: 'A' },
  id: 'hc',
  ...extra,
});

/** A mass on a prismatic joint along X with a constant load force `-loadN` (against +X) and one cylinder. */
function rig(
  params: Record<string, unknown> = {},
  options: { loadN?: number; joint?: Record<string, unknown>; steps?: Parameters<typeof runSteps>[0] } = {},
): CadDocument {
  return runSteps([
    { command: 'add_box', params: { size: [20, 20, 20], position: [0, 0, 10], anchor: 'center' }, as: 'geo' },
    { command: 'add_rigid_body', params: { entityIds: ['$geo'], id: 'b_h', massKg: MASS } },
    {
      command: 'add_body_joint',
      params: { kind: 'prismatic', child: 'b_h', parent: 'ground', anchor: [0, 0, 10], axis: [1, 0, 0], id: 'j_h', ...options.joint },
    },
    noGravity,
    { command: 'add_load_schedule', params: { joint: 'j_h', kind: 'force', constant: -(options.loadN ?? reference.loadN) } },
    ...(options.steps ?? []),
    { command: 'add_hydraulic_cylinder', params: cylinderParams(params) },
  ]).doc;
}

interface Run {
  readonly summary: string;
  readonly hydraulics: Record<string, HydraulicRunData>;
  readonly ledger?: LedgerData;
  readonly warnings: string[];
  readonly series: { jointPosition: Record<string, number[]>; jointVelocity: Record<string, number[]> };
  readonly times: number[];
}
function simulate(doc: CadDocument, engine: PhysicsEngine, params: Record<string, unknown>): Run {
  setPhysicsEngine(engine);
  const result = execute(doc, 'simulate_motion', { detail: 'drives', ...params });
  const data = result.data as Record<string, unknown>;
  return {
    summary: result.summary,
    hydraulics: data['hydraulics'] as Record<string, HydraulicRunData>,
    ...(data['ledger'] === undefined ? {} : { ledger: data['ledger'] as LedgerData }),
    warnings: data['warnings'] as string[],
    series: data['series'] as Run['series'],
    times: (data['series'] as { times: number[] }).times,
  };
}
const engines: readonly (readonly [string, () => PhysicsEngine])[] = [
  ['MuJoCo', () => mujoco],
  ['reference engine', createReferencePhysics],
];
const velocityOf = (run: Run): number[] => run.series.jointVelocity['j_h'] ?? [];
const last = (values: readonly number[]): number => values[values.length - 1] ?? 0;

describe.each(engines)('steady meter-in speed on %s (VC-DRV-28)', (_name, make) => {
  it('settles at 0.0836331 m/s and 2.5465 MPa within 1 %, flow and power balance as size_hydraulic_cylinder', () => {
    const run = simulate(rig(), make(), { duration: 0.6, timestep: 2e-4, sampleRate: 500 });
    const hyd = run.hydraulics['hc'] as HydraulicRunData;
    expect(Math.abs(last(velocityOf(run)) / reference.speedMS - 1)).toBeLessThan(0.01);
    expect(Math.abs(hyd.final.pressurePa / reference.capPressurePa - 1)).toBeLessThan(0.01);
    expect(hyd.final.speedMS).toBeCloseTo(last(velocityOf(run)), 6);
    expect(hyd.final.forceN).toBeCloseTo(reference.loadN, -1);
    expect(hyd.final.flowM3s).toBeCloseTo(hyd.final.speedMS * AREA, 7);
    expect(hyd.peak.supplyPowerW).toBeGreaterThan(reference.supplyPa * hyd.final.flowM3s);
    expect(hyd.cavitatedSteps).toBe(0);
    expect(run.warnings.join('|')).not.toMatch(/HYD_/);
  });
});

describe('the chamber dynamics against the linearised closed form', () => {
  // a light-damped chamber: 8 mm² valve, a 3 L hose volume, a load at 90 % of the supply force; the operating point is moved by a 0.9 -> 0.92 opening
  // step and the run starts in equilibrium at 0.9 (steady speed and pressure)
  const OPEN_FROM = 0.9;
  const OPEN_TO = 0.92;
  const orificeMm2 = 8;
  const deadCm3 = 3000;
  const loadN = 0.9 * reference.supplyPa * AREA;
  const specAt = (opening: number): HydraulicSpec => ({
    boreM: reference.boreM,
    rodM: 0.022,
    supplyPa: reference.supplyPa,
    orificeM2: opening * orificeMm2 * 1e-6,
    dischargeCoefficient: reference.cd,
    densityKgM3: reference.densityKgM3,
    loadN,
    direction: 'extend',
  });
  const startSpeed = steadyState(specAt(OPEN_FROM)).speedMS;
  const finalSpeed = steadyState(specAt(OPEN_TO)).speedMS;
  const stepDoc = (): CadDocument =>
    rig(
      { orificeAreaMm2: orificeMm2, deadVolumeCm3: deadCm3, initialPressurePa: loadN / AREA, valveProfile: 'vo', opening: undefined },
      {
        loadN,
        joint: { initialVelocity: startSpeed },
        steps: [
          {
            command: 'add_motion_profile',
            params: {
              id: 'vo',
              quantity: 'opening',
              unit: 'fraction',
              start: OPEN_FROM,
              segments: [
                { kind: 'dwell', duration: 0.02 },
                { kind: 'move', law: 'linear', to: OPEN_TO, duration: 2e-4 },
              ],
            },
          },
        ],
      },
    );

  /** Zero crossings and extrema of the deviation from the final speed after the step. */
  function ringing(run: Run): { halfPeriodS: number; decrement: number } {
    const times = run.times;
    const deviation = velocityOf(run).map((v) => v - finalSpeed);
    const crossings: number[] = [];
    const extrema: number[] = [];
    let peak = 0;
    for (let i = 1; i < deviation.length; i++) {
      const [a, b] = [deviation[i - 1] ?? 0, deviation[i] ?? 0];
      if ((times[i] ?? 0) < 0.0205) continue;
      peak = Math.max(peak, Math.abs(b));
      if (a * b < 0) {
        crossings.push((times[i - 1] ?? 0) + ((times[i] ?? 0) - (times[i - 1] ?? 0)) * (a / (a - b)));
        extrema.push(peak);
        peak = 0;
      }
    }
    const halves = crossings.slice(1).map((t, i) => t - (crossings[i] ?? 0));
    const first = extrema[1] ?? 0;
    const third = extrema[3] ?? 1;
    return { halfPeriodS: halves.slice(0, 4).reduce((s, t) => s + t, 0) / 4, decrement: Math.log(first / third) / 2 };
  }

  it.each(engines)('%s: damped frequency within 1 % and damping ratio within 3 % of omega, zeta from linearised()', (_name, make) => {
    const run = simulate(stepDoc(), make(), { duration: 0.5, timestep: 1e-4, sampleRate: 5000 });
    // chamber volume at the middle of the ringing window: dead volume + area x extension (20 mm + the travel so far)
    const volume = deadCm3 * 1e-6 + AREA * (0.02 + startSpeed * 0.02 + finalSpeed * 0.12);
    const modes = linearised(specAt(OPEN_TO), { bulkModulusPa: BULK, volumeM3: volume, massKg: MASS });
    expect(modes).not.toBeNull();
    const { omega, zeta } = modes as { omega: number; zeta: number };
    const dampedOmega = omega * Math.sqrt(1 - zeta * zeta);
    const measured = ringing(run);
    expect(Math.abs(Math.PI / measured.halfPeriodS / dampedOmega - 1)).toBeLessThan(0.01);
    const measuredZeta = measured.decrement / Math.sqrt((4 * Math.PI ** 2) / 4 + measured.decrement ** 2);
    expect(Math.abs(measuredZeta / zeta - 1)).toBeLessThan(0.03);
    expect(Math.abs(last(velocityOf(run)) / finalSpeed - 1)).toBeLessThan(0.02);
  });
});

describe('the energy books', () => {
  const doc = (): CadDocument => rig({ orificeAreaMm2: 0.2 });

  it.each(engines)(
    '%s: supply = orifice loss + compression + piston work, and the piston work is the mass kinetic energy plus the load work',
    (_name, make) => {
      const run = simulate(doc(), make(), { duration: 0.3, timestep: 1e-4, sampleRate: 1000 });
      const hyd = run.hydraulics['hc'] as HydraulicRunData;
      const energy = hyd.energy;
      expect(energy).not.toBeNull();
      const { supplyJ, orificeLossJ, compressionJ, pistonWorkJ } = energy as NonNullable<HydraulicRunData['energy']>;
      expect(pistonWorkJ).toBeCloseTo(supplyJ - orificeLossJ - compressionJ, 9);
      const v = last(velocityOf(run));
      const travelled = last(run.series.jointPosition['j_h'] ?? []);
      const mechanical = 0.5 * MASS * v * v + reference.loadN * travelled;
      expect(Math.abs(pistonWorkJ - mechanical) / pistonWorkJ).toBeLessThan(1e-3);
      // compression energy = V (p1² - p0²) / (2 beta) between the recorded end states
      const volume = DEAD_CM3 * 1e-6 + AREA * (0.02 + travelled);
      const pressure = hyd.final.pressurePa;
      expect(compressionJ).toBeCloseTo((volume * (pressure ** 2 - reference.capPressurePa ** 2)) / (2 * BULK), 1);
      expect(orificeLossJ).toBeGreaterThan(0);
    },
  );

  it('on MuJoCo the document ledger lists the three hydraulic entries and closes within 1e-3', () => {
    const run = simulate(doc(), mujoco, { duration: 0.3, timestep: 1e-4, sampleRate: 1000 });
    const kinds = (run.ledger?.entries ?? []).map((entry) => entry.kind);
    expect(kinds).toEqual(expect.arrayContaining(['hydraulic_input', 'orifice_loss', 'fluid_compression']));
    expect(run.ledger?.closure).toBe('pass');
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
    const entry = (kind: string): number => run.ledger?.entries.find((candidate) => candidate.kind === kind)?.joules ?? Number.NaN;
    expect(entry('hydraulic_input')).toBeCloseTo(run.hydraulics['hc']?.energy?.supplyJ ?? Number.NaN, 9);
  });
});

describe('MuJoCo against the reference engine', () => {
  it('the joint position and speed series and the chamber pressure agree to 1e-6 m, 1e-5 m/s and 1 Pa', () => {
    const doc = rig({ orificeAreaMm2: 0.2 });
    const params = { duration: 0.3, timestep: 1e-4, sampleRate: 1000 };
    const a = simulate(doc, mujoco, params);
    const b = simulate(doc, createReferencePhysics(), params);
    const worst = (x: readonly number[], y: readonly number[]): number =>
      x.reduce((m, v, i) => Math.max(m, Math.abs(v - (y[i] ?? Number.NaN))), 0);
    expect(worst(a.series.jointPosition['j_h'] ?? [], b.series.jointPosition['j_h'] ?? [])).toBeLessThan(1e-6);
    expect(worst(velocityOf(a), velocityOf(b))).toBeLessThan(1e-5);
    expect(Math.abs((a.hydraulics['hc']?.final.pressurePa ?? 0) - (b.hydraulics['hc']?.final.pressurePa ?? 1))).toBeLessThan(1);
  });

  it('check_motion_truth with the reference engine passes the cross-check on a hydraulic document', async () => {
    const { setReferencePhysicsEngine } = await import('@core/dynamics/physicsEngine');
    setPhysicsEngine(mujoco);
    setReferencePhysicsEngine(createReferencePhysics());
    try {
      const truth = execute(rig({ orificeAreaMm2: 0.2 }), 'check_motion_truth', {
        duration: 0.2,
        timestep: 1e-4,
        engines: ['reference'],
        level: 'quick',
      });
      const item = (truth.data as { items: { code: string; status: string }[] }).items.find(
        (candidate) => candidate.code === 'DRV_ENGINE_CROSSCHECK',
      );
      expect(item?.status).toBe('pass');
    } finally {
      setReferencePhysicsEngine(null);
    }
  });
});

describe('directions, signs and the named warnings', () => {
  it('retract feeds the annulus: the steady speed follows size_hydraulic_cylinder for the annulus area', () => {
    const annulus = AREA - circleArea(0.022);
    const loadN = 3000;
    const spec: HydraulicSpec = {
      boreM: reference.boreM,
      rodM: 0.022,
      supplyPa: reference.supplyPa,
      orificeM2: reference.valveAreaM2,
      dischargeCoefficient: reference.cd,
      densityKgM3: reference.densityKgM3,
      loadN,
      direction: 'retract',
    };
    const steady = steadyState(spec);
    // extension is -X, so retracting moves along +X against a load pushing along -X
    const doc = rig(
      { direction: 'retract', extendsAlong: 'negative', initialPressurePa: loadN / annulus, initialExtensionMm: 150 },
      { loadN },
    );
    const run = simulate(doc, mujoco, { duration: 0.5, timestep: 2e-4, sampleRate: 500 });
    expect(Math.abs(last(velocityOf(run)) / steady.speedMS - 1)).toBeLessThan(0.01);
    expect(last(velocityOf(run))).toBeGreaterThan(0);
    const hyd = run.hydraulics['hc'] as HydraulicRunData;
    expect(hyd.final.speedMS).toBeLessThan(0);
    expect(hyd.final.forceN).toBeLessThan(0);
    expect(hyd.final.pressurePa / (loadN / annulus)).toBeCloseTo(1, 2);
  });

  it('extendsAlong negative mirrors the joint: the same cylinder on the same load moves along -X', () => {
    // a load along +X opposes an extension along -X
    const doc = rig({ extendsAlong: 'negative' }, { loadN: -reference.loadN });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.6, timestep: 2e-4, sampleRate: 500 });
    expect(Math.abs(last(velocityOf(run)) / -reference.speedMS - 1)).toBeLessThan(0.01);
  });

  it('a closed valve holds the load like a stiff spring and the oil stays below the supply', () => {
    const doc = rig({ opening: 1e-6, orificeAreaMm2: 0.2 });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.2, timestep: 1e-4, sampleRate: 500 });
    const hyd = run.hydraulics['hc'] as HydraulicRunData;
    expect(Math.abs(hyd.final.pressurePa / reference.capPressurePa - 1)).toBeLessThan(0.05);
    expect(Math.abs(last(run.series.jointPosition['j_h'] ?? []))).toBeLessThan(2e-4);
  });

  it('an overrunning load drives oil back to the supply: HYD_OVERPRESSURE, and the supply energy is negative', () => {
    const doc = rig({ initialPressurePa: reference.supplyPa }, { loadN: 1.25 * reference.supplyPa * AREA });
    const run = simulate(doc, mujoco, { duration: 0.15, timestep: 1e-4, sampleRate: 500 });
    expect(run.warnings.join('|')).toMatch(/HYD_OVERPRESSURE/);
    expect(run.hydraulics['hc']?.energy?.supplyJ).toBeLessThan(0);
    expect(run.hydraulics['hc']?.peak.pressurePa).toBeGreaterThan(reference.supplyPa);
  });

  it('a load that pulls the rod faster than the valve feeds it cavitates the chamber (HYD_CAVITATION, pressure held at tank)', () => {
    const doc = rig({ orificeAreaMm2: 0.05, initialPressurePa: 0 }, { loadN: -4000 });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.1, timestep: 1e-4, sampleRate: 500 });
    expect(run.warnings.join('|')).toMatch(/HYD_CAVITATION/);
    expect(Math.min(...(run.hydraulics['hc']?.series?.pressurePa ?? [1]))).toBeGreaterThanOrEqual(0);
  });

  it('cavitation conserves oil: the flow is the orifice flow, and the integral of Q equals the volume opened plus the compression minus the void', () => {
    const doc = rig({ orificeAreaMm2: 0.05, initialPressurePa: 0, strokeMm: 1000 }, { loadN: -4000 });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.1, timestep: 1e-4, sampleRate: 10000 });
    const hyd = run.hydraulics['hc'] as HydraulicRunData;
    const series = hyd.series as NonNullable<HydraulicRunData['series']>;
    expect(hyd.cavitatedSteps).toBeGreaterThan(100);
    expect(hyd.peakVoidM3).toBeGreaterThan(1e-5);
    const dt = 1e-4;
    const supplied = series.flowM3s.reduce((sum, flow) => sum + flow * dt, 0);
    const opened = AREA * ((series.extensionM.at(-1) ?? 0) - 0.02);
    const compressed = ((series.chamberVolumeM3.at(-1) ?? 0) * (series.pressurePa.at(-1) ?? 0)) / BULK;
    const voidNow = series.voidM3.at(-1) ?? 0;
    // the integral of Q = the volume the piston opened + the compression of the oil - the void still open (the volume the oil could not fill) (second order in the step)
    expect(Math.abs(supplied - (opened + compressed - voidNow)) / opened).toBeLessThan(0.02);
    expect(voidNow).toBeGreaterThan(1e-5);
    // the orifice limit: no step moves more oil than c sqrt(ps) allows
    const limit = reference.cd * 0.05e-6 * Math.sqrt((2 * reference.supplyPa) / reference.densityKgM3);
    expect(Math.max(...series.flowM3s)).toBeLessThanOrEqual(limit * (1 + 1e-9));
  });

  it('the energy ledger closes through a cavitation cycle (compression is the state function, the cavity loss rides with the orifice loss)', () => {
    const doc = rig({ orificeAreaMm2: 0.05, initialPressurePa: 0, strokeMm: 1000 }, { loadN: -4000 });
    const run = simulate(doc, mujoco, { duration: 0.1, timestep: 1e-4, sampleRate: 1000 });
    expect(run.hydraulics['hc']?.cavitatedSteps).toBeGreaterThan(100);
    // measured 4.1e-10 (VC-DRV-28 gate 1e-3): the cavity loss rides with the orifice loss and the onset books close exactly
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-9);
  });

  it('a held load that never pulls the chamber to tank does not warn HYD_CAVITATION', () => {
    const run = simulate(rig({ orificeAreaMm2: 0.2 }), createReferencePhysics(), { duration: 0.3, timestep: 1e-4, sampleRate: 500 });
    expect(run.hydraulics['hc']?.cavitatedSteps).toBe(0);
    expect(run.warnings.join('|')).not.toMatch(/HYD_CAVITATION/);
  });

  it('a stroke overrun warns HYD_STROKE_EXCEEDED with the travel past the end', () => {
    const doc = rig({ strokeMm: 25, orificeAreaMm2: 1 });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.6, timestep: 2e-4, sampleRate: 200 });
    expect(run.warnings.join('|')).toMatch(/HYD_STROKE_EXCEEDED/);
    expect(run.hydraulics['hc']?.strokeOvertravelM).toBeGreaterThan(0.01);
  });

  it('an unsourced cylinder is flagged HYD_PARAM_UNSOURCED', () => {
    const doc = rig({ source: undefined });
    const run = simulate(doc, createReferencePhysics(), { duration: 0.05, timestep: 2e-4, sampleRate: 100 });
    expect(run.warnings.join('|')).toMatch(/HYD_PARAM_UNSOURCED/);
  });
});

describe('the step budget', () => {
  it('refuses a step above omega x dt = 0.1 with DRV_STEP_TOO_COARSE and the largest step', () => {
    setPhysicsEngine(createReferencePhysics());
    const result = execute(rig({ orificeAreaMm2: 0.2 }), 'simulate_motion', { duration: 0.1, timestep: 2e-3 });
    expect(result.summary).toMatch(/DRV_STEP_TOO_COARSE/);
    expect(result.summary).toMatch(/hydraulic cylinder 'hc'/);
    expect(result.summary).toMatch(/at most 2\.\d+e-4 s|at most 0\.000\d+ s/);
  });

  it('the auto step halves until the chamber fits and the run reports it', () => {
    const run = simulate(rig(), createReferencePhysics(), { duration: 0.1 });
    expect(run.summary).not.toMatch(/rejected/);
    expect(run.warnings.join('|')).toMatch(/timestep halved/);
  });
});

describe('a cylinder next to a datasheet motor (one actuator block, one ledger)', () => {
  const doc = (): CadDocument =>
    runSteps(
      [
        ...spinner('r', 1e-3, [200, 0, 0]),
        { command: 'add_motor', params: { joint: 'j_r', id: 'm', kind: 'dc', datasheet: MAXON_SHEET, source: MAXON_SOURCE } },
        { command: 'set_motor_drive', params: { motor: 'm', mode: 'voltage', volts: 12 } },
      ],
      rig({ orificeAreaMm2: 0.2 }),
    ).doc;

  it.each(engines)('%s: both report, the cylinder is unchanged by the motor, and the ledger lists both kinds of input', (_name, make) => {
    const params = { duration: 0.2, timestep: 1e-4, sampleRate: 1000 };
    const alone = simulate(rig({ orificeAreaMm2: 0.2 }), make(), params);
    const both = simulate(doc(), make(), params);
    expect(both.hydraulics['hc']?.final.pressurePa).toBeCloseTo(alone.hydraulics['hc']?.final.pressurePa ?? Number.NaN, 6);
    expect(both.series.jointVelocity['j_h']?.at(-1)).toBeCloseTo(alone.series.jointVelocity['j_h']?.at(-1) ?? Number.NaN, 9);
    expect(both.series.jointVelocity['j_r']?.at(-1) ?? 0).toBeGreaterThan(10);
    expect(both.hydraulics['hc']?.energy?.supplyJ).toBeCloseTo(alone.hydraulics['hc']?.energy?.supplyJ ?? Number.NaN, 9);
  });

  it('MuJoCo ledger: electrical_input and hydraulic_input side by side, closing within 1e-3', () => {
    const run = simulate(doc(), mujoco, { duration: 0.2, timestep: 1e-4, sampleRate: 1000 });
    const kinds = (run.ledger?.entries ?? []).map((entry) => entry.kind);
    expect(kinds).toEqual(expect.arrayContaining(['electrical_input', 'copper', 'hydraulic_input', 'orifice_loss', 'fluid_compression']));
    expect(run.ledger?.closureRelative ?? 1).toBeLessThan(1e-3);
  });
});

describe('a document that was edited behind the commands names the problem at run time', () => {
  const profiled = (): CadDocument =>
    rig(
      { valveProfile: 'vo', opening: undefined },
      {
        steps: [
          {
            command: 'add_motion_profile',
            params: { id: 'vo', quantity: 'opening', unit: 'fraction', segments: [{ kind: 'dwell', duration: 1 }], start: 1 },
          },
        ],
      },
    );
  const edited = (change: (dynamics: ReturnType<typeof dynamicsOf>) => ReturnType<typeof dynamicsOf>): CadDocument => {
    const doc = profiled();
    return withDynamics(doc, change(dynamicsOf(doc)));
  };
  const refusal = (doc: CadDocument): string => {
    setPhysicsEngine(createReferencePhysics());
    return execute(doc, 'simulate_motion', { duration: 0.01, timestep: 1e-4 }).summary;
  };

  it('a profile that vanished, changed quantity, unit or content', () => {
    const profile = (dynamics: ReturnType<typeof dynamicsOf>): NonNullable<ReturnType<typeof dynamicsOf>['profiles']>[string] => {
      const found = dynamics.profiles?.['vo'];
      if (found === undefined) throw new Error('no profile');
      return found;
    };
    expect(refusal(edited((d) => ({ ...d, profiles: {} })))).toMatch(/HYD_PROFILE_INVALID — valve of 'hc': profile 'vo' not found/);
    expect(refusal(edited((d) => ({ ...d, profiles: { vo: { ...profile(d), quantity: 'force', unit: 'N' } } })))).toMatch(
      /needs an opening profile, 'vo' is force/,
    );
    expect(refusal(edited((d) => ({ ...d, profiles: { vo: { ...profile(d), unit: 'rpm' } } })))).toMatch(
      /unit 'rpm' is not an opening unit/,
    );
    expect(
      refusal(edited((d) => ({ ...d, profiles: { vo: { ...profile(d), segments: [{ kind: 'move', law: 'cycloidal', to: 1 }] } } }))),
    ).toMatch(/HYD_PROFILE_INVALID — profile 'vo': DRV_PROFILE_/);
  });

  it('a joint that is not prismatic, and a percent profile that drives the opening', () => {
    expect(
      refusal(
        edited((d) => ({
          ...d,
          joints: { ...d.joints, j_h: { ...(d.joints['j_h'] as NonNullable<(typeof d.joints)[string]>), kind: 'revolute' } },
        })),
      ),
    ).toMatch(/HYD_JOINT_INVALID — hydraulic cylinder 'hc': joint 'j_h' is not a prismatic joint/);
    const percent = edited((d) => ({
      ...d,
      profiles: { vo: { ...(d.profiles?.['vo'] as NonNullable<NonNullable<typeof d.profiles>[string]>), unit: '%', start: 50 } },
    }));
    setPhysicsEngine(createReferencePhysics());
    const run = execute(percent, 'simulate_motion', { duration: 0.01, timestep: 1e-4, detail: 'drives' });
    const series = (run.data as { hydraulics: Record<string, HydraulicRunData> }).hydraulics['hc']?.series;
    expect(series?.opening.at(-1)).toBeCloseTo(0.5, 9);
  });
});
