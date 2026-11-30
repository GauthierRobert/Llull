/**
 * Pivoting wing mass (13 FLT M4b, FLT-D50): vehicle inertia / centre of mass against a hand parallel-axis computation, hinge reaction against
 * m g r and the equilibrium aero + weight, displaced-weight torque, set_pivot_wing_mass, and a MuJoCo run (hinge loads, gravity torque, determinism).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execute } from '@core/commands/registry';
import { setPhysicsEngine } from '@core/dynamics/physicsEngine';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { Inertia3 } from '@dynamics/flight/controller';
import type { FlightMetrics } from '@dynamics/flight/flightMetrics';
import {
  displacedWeightTorque,
  hingeReaction,
  inertiaWithoutWings,
  pivotedMassProperties,
  turn,
  type HingeRuntime,
} from '@dynamics/flight/pivotMass';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { expectNoOp } from '../../helpers/expectNoOp';
import { flightDocument } from '@dynamics/flight/document';
import { airframe, flightData, G, glider, rotorParams, step } from './flightFixture';

beforeAll(async () => setPhysicsEngine(await createMujocoPhysics()));
afterAll(() => setPhysicsEngine(null));

/** 2 kg wing 1 m from its hinge along +x, pivot axis +y through the vehicle's centre of mass, principal inertia [0.1, 0.2, 0.3]. */
const hinge: HingeRuntime = { massKg: 2, axis: [0, 1, 0], hinge: [0, 0, 0], centre: [1, 0, 0], inertia: [0.1, 0.2, 0.3] };
const vehicleInertia: Inertia3 = [
  [1, 0, 0],
  [0, 2, 0],
  [0, 0, 3],
];
const near = (actual: readonly number[], expected: readonly number[], digits = 9): void =>
  expected.forEach((value, i) => expect(actual[i] as number).toBeCloseTo(value, digits));

describe('pivotedMassProperties (parallel axis + rotation)', () => {
  it('is the vehicle itself at pivot 0', () => {
    const at0 = pivotedMassProperties(10, vehicleInertia, [{ hinge, deg: 0 }]);
    near(at0.centreShiftM, [0, 0, 0]);
    vehicleInertia.forEach((row, i) => near(at0.inertia[i] as Vec3, row));
  });

  it('at 90° nose up the wing hangs 1 m below the hinge: hand-computed tensor about the shifted centre of mass', () => {
    // wing at pivot 0: diag(0.1, 0.2, 0.3) + 2 diag(0, 1, 1) = diag(0.1, 2.2, 2.3); at 90° about +y the principal axes turn (x -> -z, z -> x):
    // diag(0.3, 0.2, 0.1) + 2 diag(1, 1, 0) = diag(2.3, 2.2, 0.1); vehicle about the modelled centre diag(3.2, 2, 0.8)
    // centre shift 2 ((0,0,-1) - (1,0,0)) / 10 = (-0.2, 0, -0.2); minus M (|d|² I - d dᵀ) = [[0.4, 0, -0.4], [0, 0.8, 0], [-0.4, 0, 0.4]]
    const at90 = pivotedMassProperties(10, vehicleInertia, [{ hinge, deg: 90 }]);
    near(at90.centreShiftM, [-0.2, 0, -0.2]);
    near(at90.inertia[0], [2.8, 0, 0.4]);
    near(at90.inertia[1], [0, 1.2, 0]);
    near(at90.inertia[2], [0.4, 0, 0.4]);
  });

  it('turn is right-handed about the axis: +y by 90° takes +x to -z', () => {
    near(turn([0, 1, 0], 90, [1, 0, 0]), [0, 0, -1]);
  });
});

describe('hingeReaction', () => {
  const level = { orientation: [1, 0, 0, 0] as [number, number, number, number], angularVelocity: [0, 0, 0] as Vec3 };
  const rest = {
    ...level,
    angularAcceleration: [0, 0, 0] as Vec3,
    linearAcceleration: [0, 0, 0] as Vec3,
    deg: 0,
    rateRadS: 0,
    accelRadS2: 0,
    aeroForce: [0, 0, 0] as Vec3,
    aeroMoment: [0, 0, 0] as Vec3,
    gravity: [0, 0, -G] as Vec3,
  };

  it('static hinge moment of a fixed wing under gravity is m g r (and the force its weight)', () => {
    const load = hingeReaction(hinge, rest);
    near(load.force, [0, 0, 2 * G]);
    near(load.moment, [0, -2 * G * 1, 0]);
    expect(Math.abs(load.axialNm)).toBeCloseTo(2 * G, 9);
    // at 90° the wing hangs below the hinge: no moment arm, the hinge carries the weight only
    const hanging = hingeReaction(hinge, { ...rest, deg: 90 });
    near(hanging.force, [0, 0, 2 * G]);
    near(hanging.moment, [0, 0, 0]);
  });

  it('hover equilibrium: the hinge carries the wing weight minus the aero force (a = 0), and the aero moment about the wing centre', () => {
    const aeroForce: Vec3 = [-3, 0, 40];
    const aeroMoment: Vec3 = [0, 5, 0];
    const load = hingeReaction(hinge, { ...rest, aeroForce, aeroMoment });
    near(load.force, [3, 0, 2 * G - 40]);
    // moment about the wing centre of the aero wrench: aeroMoment - r x F with r = (1, 0, 0): (0, 5 - (-40), 0) = (0, 45, 0)
    // hinge moment: s x F_hinge - M_aero_wc = (1, 0, 0) x (3, 0, 2G - 40) - (0, 45, 0)
    near(load.moment, [0, -(2 * G - 40) - 45, 0]);
  });

  it('inertial terms: linear acceleration adds m a, an angular acceleration adds m α × arm and the wing inertia', () => {
    const accelerated = hingeReaction(hinge, { ...rest, linearAcceleration: [0, 0, 3] });
    near(accelerated.force, [0, 0, 2 * (3 + G)]);
    const spinning = hingeReaction(hinge, { ...rest, gravity: [0, 0, 0], angularAcceleration: [0, 4, 0] });
    // wing centre 1 m on +x, α = 4 rad/s² about y: a = α × s = (0, 4, 0) × (1, 0, 0) = (0, 0, -4) -> F = 2 (0, 0, -4)
    near(spinning.force, [0, 0, -8]);
    // M = I α + s × F = 0.2 · 4 + (1, 0, 0) × (0, 0, -8) = (0, 0.8 + 8, 0)
    near(spinning.moment, [0, 8.8, 0]);
    // gyroscopic: ω = (3, 0, 4): ω × I ω = ((Ixx - Izz) · 3 · 4 in y) = -2.4
    const gyro = hingeReaction({ ...hinge, centre: [0, 0, 0] }, { ...rest, gravity: [0, 0, 0], angularVelocity: [3, 0, 4] });
    near(gyro.moment, [0, -2.4, 0]);
  });
});

describe('displacedWeightTorque (specific force g - a)', () => {
  it('is m (c(δ) - c(0)) × (g - a) about the modelled centre of mass: the weight when supported, zero in free fall', () => {
    // wing centre 1 m on +x: at 90° it is at (0, 0, -1): shift (-1, 0, -1): 2 (-1, 0, -1) × (0, 0, -G)
    near(displacedWeightTorque(hinge, 90, [1, 0, 0, 0], [0, 0, -G], [0, 0, 0]), [0, -2 * G, 0]);
    near(displacedWeightTorque(hinge, 0, [1, 0, 0, 0], [0, 0, -G], [0, 0, 0]), [0, 0, 0]);
    near(displacedWeightTorque(hinge, 90, [1, 0, 0, 0], [0, 0, -G], [0, 0, -G]), [0, 0, 0]);
    near(displacedWeightTorque(hinge, 90, [1, 0, 0, 0], [0, 0, -G], [0, 0, 2]), [0, -2 * (G + 2), 0]);
  });

  it('a wing that leaves no positive-definite body inertia is detected', () => {
    const big: Inertia3 = [
      [5, 0, 0],
      [0, 5, 0],
      [0, 0, 5],
    ];
    expect(inertiaWithoutWings(big, [hinge])?.[1]).toEqual([0, 5 - 2.2, 0]);
    expect(inertiaWithoutWings(vehicleInertia, [hinge])).toBeNull();
    expect(
      inertiaWithoutWings(
        [
          [-1, 0, 0],
          [0, 1, 0],
          [0, 0, 1],
        ],
        [],
      ),
    ).toBeNull();
  });
});

const wing = {
  name: 'wing',
  pivots: true,
  sections: [
    { leadingEdge: [250, 0, 0], chord: 1000 },
    { leadingEdge: [250, 3000, 0], chord: 1000 },
  ],
  spanwisePanels: 16,
  chordwisePanels: 4,
};

/** A free body with the 6 m x 1 m wing (flow frame x = -x_body) pivoting ±10° about x = 250 mm; the wing's mass centre at (-250, 1500, 0) mm. */
function pivoting(massKg: number, gravity: Vec3, inertia: number): CadDocument {
  const doc = airframe(massKg, [inertia, inertia, inertia], gravity);
  const table = step(doc, 'generate_aero_table', {
    body: 'frame',
    surfaces: [wing],
    momentCentre: [0, 0, 0],
    id: 'w',
    pivotsDeg: [-10, 10],
    pivotPoint: [250, 0, 0],
    servo: { rateDegS: 10 },
  }).doc;
  return step(table, 'set_pivot_wing_mass', {
    surface: 'w',
    massKg: 100,
    centreOfMass: [-250, 1500, 0],
    axisPoint: [250, 0, 0],
    inertiaKgM2: [5, 1, 5],
  }).doc;
}

const fly = (doc: CadDocument, scenario: Record<string, unknown>, params: Record<string, unknown> = {}): FlightMetrics => {
  const defined = step(doc, 'define_flight_scenario', { body: 'frame', id: 's', ...scenario }).doc;
  return flightData(defined, 'run_flight', { scenario: 's', ...params }) as unknown as FlightMetrics;
};

describe('set_pivot_wing_mass', () => {
  it('stores the wing on the surface (default point mass) and replaces an earlier one', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e5);
    expect(doc.flight?.aeroSurfaces?.['w']?.pivotBody).toEqual({
      massKg: 100,
      centreOfMass: [-250, 1500, 0],
      inertiaKgM2: [5, 1, 5],
      axisPoint: [250, 0, 0],
    });
    const again = execute(doc, 'set_pivot_wing_mass', { surface: 'w', massKg: 50, centreOfMass: [0, 0, 0], axisPoint: [0, 0, 0] });
    expect(again.affected).toEqual(['w']);
    expect(again.summary).toContain('defaulted: point mass');
    expect(again.document.flight?.aeroSurfaces?.['w']?.pivotBody?.inertiaKgM2).toEqual([0, 0, 0]);
    expect(doc.flight?.aeroSurfaces?.['w']?.pivotBody?.massKg).toBe(100);
  });

  it('is a no-op for an unknown surface, a surface without a servo and a non-positive mass', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e5);
    const base = { massKg: 1, centreOfMass: [0, 0, 0], axisPoint: [0, 0, 0] };
    expectNoOp(execute(doc, 'set_pivot_wing_mass', { surface: 'nope', ...base }), doc);
    expectNoOp(execute(doc, 'set_pivot_wing_mass', { surface: 'w', ...base, massKg: 0 }), doc);
    const fixed = step(airframe(10, [1, 1, 1], [0, 0, 0]), 'generate_aero_table', {
      body: 'frame',
      surfaces: [{ ...wing, pivots: false }],
      momentCentre: [0, 0, 0],
      id: 'f',
    }).doc;
    expectNoOp(execute(fixed, 'set_pivot_wing_mass', { surface: 'f', ...base }), fixed);
  });

  it('a run refuses a wing as heavy as the body', () => {
    const doc = pivoting(100, [0, 0, 0], 100);
    const defined = step(doc, 'define_flight_scenario', { body: 'frame', id: 's', durationS: 0.01 }).doc;
    const result = execute(defined, 'run_flight', { scenario: 's' });
    expect(result.data).toBeUndefined();
    expect(result.summary).toContain('not smaller than the vehicle body');
  });
});

describe('pivoting wing in run_flight', () => {
  it('level flight with the pivot at 10°: the hinge carries -F_aero (a ≈ 0, no gravity) and reports peaks; the wing hangs behind the pivot axis', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e6);
    const metrics = fly(
      doc,
      { durationS: 0.1, setpoints: [{ t: 0, pivotDeg: { w: 10 } }], initialVelocity: [20, 0, 0] },
      { detail: 'series' },
    );
    const surface = metrics.aero['w'];
    const hingeMetrics = surface?.hinge;
    expect(hingeMetrics).toBeDefined();
    const q = 0.5 * 1.225 * 400;
    const lift = (surface?.finalLiftN as number) / 1;
    const drag = surface?.finalDragN as number;
    expect(lift).toBeGreaterThan(0);
    expect(q).toBeGreaterThan(0);
    const force = hingeMetrics?.final.forceN as Vec3;
    // F_aero (body axes) = (-drag, 0, lift) at alpha 0; wing 100 kg of a 1e5 kg body: m a is 0.1 % of the aero force
    expect(Math.abs(force[0] - drag) / drag).toBeLessThan(0.01);
    expect(Math.abs(force[2] + lift) / lift).toBeLessThan(0.01);
    expect(hingeMetrics?.peakForceN).toBeGreaterThanOrEqual(Math.hypot(...force) - 1e-6);
    expect(hingeMetrics?.peakAxialNm).toBeGreaterThan(0);
    expect(hingeMetrics?.vehicleMassProperties.massKg).toBe(1e5);
    const series = (
      metrics as unknown as {
        series: { hinge: Record<string, { pivotDeg: number[]; forceN: number[][] }>; vehicleMass: { centreShiftM: number[][] } };
      }
    ).series;
    expect(series.hinge['w']?.pivotDeg.at(-1)).toBeCloseTo(10, 6);
    expect(series.hinge['w']?.forceN.length).toBe(series.vehicleMass.centreShiftM.length);
    // 100 kg turned 10° about a 0.5 m arm: horizontal shift -0.5 (1 - cos 10°) / 1e5 of the vehicle's mass, vertical 0.5 sin 10° (wing trailing edge down)
    const shift = series.vehicleMass.centreShiftM.at(-1) as number[];
    expect(shift[2]).toBeCloseTo((100 * -0.5 * Math.sin((10 * Math.PI) / 180)) / 1e5, 9);
    expect(shift[0]).toBeCloseTo((100 * -0.5 * (Math.cos((10 * Math.PI) / 180) - 1)) / 1e5, 9);
  });

  it('free fall: the displaced wing mass weighs nothing, no torque (ω ≈ 0)', () => {
    const doc = pivoting(1e3, [0, 0, -G], 2e3);
    const metrics = fly(doc, { durationS: 0.1, setpoints: [{ t: 0, pivotDeg: { w: 5 } }] }, { detail: 'series', sampleRate: 1000 });
    const series = (metrics as unknown as { series: { bodyRateDegS: number[][] } }).series;
    expect(Math.abs((series.bodyRateDegS.at(-1) as number[])[1] as number)).toBeLessThan(2e-4);
  });

  it('supported (rotor thrust = weight, a ≈ 0): ω_y = m g s_x t / J within 3 % (5° commanded at t = 0)', () => {
    const inertia = 2e3;
    const massKg = 1e3;
    // static thrust ct ρ n² D⁴ = M g with ct 0.1, D 1 m, ρ 1.225
    const rpm = 60 * Math.sqrt((massKg * G) / (0.1 * 1.225));
    const doc = step(
      pivoting(massKg, [0, 0, -G], inertia),
      'add_rotor',
      rotorParams({ id: 'r', rpm, diameter: 1, thrustCoefficient: 0.1 }),
    ).doc;
    const metrics = fly(
      doc,
      { durationS: 0.1, setpoints: [{ t: 0, pivotDeg: { w: 5 } }] },
      { detail: 'series', sampleRate: 1000, timestep: 0.0005 },
    );
    const series = (metrics as unknown as { series: { bodyRateDegS: number[][]; velocityMps: number[][] } }).series;
    expect(Math.abs((series.velocityMps.at(-1) as number[])[2] as number)).toBeLessThan(1e-3);
    const sx = 0.5 * (1 - Math.cos((5 * Math.PI) / 180));
    const expected = ((100 * G * sx * 0.1) / inertia) * (180 / Math.PI);
    const last = series.bodyRateDegS.at(-1) as number[];
    expect(Math.abs((last[1] as number) - expected) / Math.abs(expected)).toBeLessThan(0.03);
  });

  it('a servo start / stop is an impulse, not a load: peakAxialNm does not depend on dt, the impulse is reported apart', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e6);
    const run = (timestep: number): NonNullable<FlightMetrics['aero'][string]['hinge']> =>
      fly(doc, { durationS: 1, setpoints: [{ t: 0 }, { t: 0.05, pivotDeg: { w: 5 } }], initialVelocity: [20, 0, 0] }, { timestep }).aero[
        'w'
      ]?.hinge as NonNullable<FlightMetrics['aero'][string]['hinge']>;
    const coarse = run(0.001);
    const fine = run(0.0005);
    expect(Math.abs(coarse.peakAxialNm - fine.peakAxialNm) / fine.peakAxialNm).toBeLessThan(0.05);
    expect(Math.abs(coarse.peakMomentNm - fine.peakMomentNm) / fine.peakMomentNm).toBeLessThan(0.05);
    // 10 deg/s starting from rest: |Δδ̇| = 0.1745 rad/s times the axial inertia of the wing (I_axis = 1 + 100 · 0.25 = 26 kg·m² at pivot 0)
    expect(fine.peakSlewImpulseNms).toBeGreaterThan(0.17 * 20);
    expect(fine.peakSlewImpulseNms).toBeLessThan(0.18 * 30);
    expect(fine.peakSlewImpulseTimeS).toBeGreaterThanOrEqual(0.05);
  });

  it('warns that the engine keeps the pivot-0 mass properties (FLT_PIVOT_INERTIA_NOT_COUPLED), only for a surface with a wing mass', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e6);
    expect(fly(doc, { durationS: 0.01 }).warnings.join(' ')).toContain("FLT_PIVOT_INERTIA_NOT_COUPLED: surface 'w'");
  });

  it('refuses a wing whose inertia terms leave the body inertia not positive definite', () => {
    const doc = pivoting(1e5, [0, 0, 0], 100);
    const defined = step(doc, 'define_flight_scenario', { body: 'frame', id: 's', durationS: 0.01 }).doc;
    const result = execute(defined, 'run_flight', { scenario: 's' });
    expect(result.data).toBeUndefined();
    expect(result.summary).toContain('not positive definite');
  });

  it('with two surfaces the series carries hinge only for the one with a wing mass', () => {
    const second = step(pivoting(1e5, [0, 0, 0], 1e6), 'generate_aero_table', {
      body: 'frame',
      surfaces: [{ ...wing, pivots: false }],
      momentCentre: [0, 0, 0],
      id: 'fixed',
    }).doc;
    const metrics = fly(second, { durationS: 0.02, initialVelocity: [20, 0, 0] }, { detail: 'series' });
    const series = (metrics as unknown as { series: { hinge: Record<string, unknown> } }).series;
    expect(Object.keys(series.hinge)).toEqual(['w']);
    expect(metrics.aero['fixed']?.hinge).toBeUndefined();
  });

  it('is deterministic and leaves a surface without a wing mass untouched (no hinge in metrics or series)', () => {
    const doc = pivoting(1e5, [0, 0, 0], 1e6);
    const run = (): string =>
      JSON.stringify(
        fly(doc, { durationS: 0.05, setpoints: [{ t: 0, pivotDeg: { w: 5 } }], initialVelocity: [20, 0, 0] }, { detail: 'series' }),
      );
    expect(run()).toBe(run());
    const plain = execute(doc, 'delete_dynamics_item', { id: 'w' }).document;
    const without = step(plain, 'generate_aero_table', {
      body: 'frame',
      surfaces: [wing],
      momentCentre: [0, 0, 0],
      id: 'w',
      pivotsDeg: [-10, 10],
      pivotPoint: [250, 0, 0],
      servo: { rateDegS: 10 },
    }).doc;
    const metrics = fly(without, { durationS: 0.05, initialVelocity: [20, 0, 0] }, { detail: 'series' });
    expect(metrics.aero['w']?.hinge).toBeUndefined();
    expect((metrics as unknown as { series: Record<string, unknown> }).series['hinge']).toBeUndefined();
  });
});

describe('trim and load validation with a wing mass', () => {
  it('trim_flight and linearize_flight flag the omitted displaced-weight torque (FLT_TRIM_PIVOT_MASS_IGNORED, pivotMassIgnored)', () => {
    const base = glider('+x', 'wing');
    const plain = execute(base, 'trim_flight', { scenario: 's', airspeedMps: 20, freeFlightPath: true }).data as {
      pivotMassIgnored: boolean;
      warnings: string[];
    };
    expect(plain.pivotMassIgnored).toBeUndefined();
    const doc = step(base, 'set_pivot_wing_mass', {
      surface: 'w',
      massKg: 5,
      centreOfMass: [-100, 0, 0],
      axisPoint: [-150, 0, 0],
      inertiaKgM2: [0.5, 0.1, 0.5],
    }).doc;
    const trimmed = execute(doc, 'trim_flight', { scenario: 's', airspeedMps: 20, freeFlightPath: true }).data as {
      pivotMassIgnored: boolean;
      warnings: string[];
    };
    expect(trimmed.pivotMassIgnored).toBe(true);
    expect(trimmed.warnings.join(' ')).toContain('FLT_TRIM_PIVOT_MASS_IGNORED');
    const linear = execute(doc, 'linearize_flight', { scenario: 's', airspeedMps: 20, freeFlightPath: true }).data as {
      warnings: string[];
    };
    expect(linear.warnings.join(' ')).toContain('FLT_TRIM_PIVOT_MASS_IGNORED');
  });

  it('load validation rejects a negative mass, an extra key, a bad inertia and a wing mass on a surface without a servo', () => {
    const raw = (): Record<string, unknown> => JSON.parse(JSON.stringify(pivoting(1e5, [0, 0, 0], 1e5))) as Record<string, unknown>;
    const edit = (patch: (surface: Record<string, unknown>) => void): string => {
      const copy = raw();
      patch((copy['flight'] as { aeroSurfaces: Record<string, Record<string, unknown>> }).aeroSurfaces['w'] as Record<string, unknown>);
      return flightDocument.validate(copy).join(' | ');
    };
    expect(flightDocument.validate(raw())).toEqual([]);
    const body = (s: Record<string, unknown>): Record<string, unknown> => s['pivotBody'] as Record<string, unknown>;
    expect(edit((s) => (body(s)['massKg'] = -1))).toContain('pivotBody');
    expect(edit((s) => (body(s)['extra'] = 1))).toContain('pivotBody');
    expect(edit((s) => (body(s)['inertiaKgM2'] = [1, -1, 1]))).toContain('pivotBody');
    expect(edit((s) => (s['servo'] = null))).toContain('pivotBody: needs a pivot servo');
  });
});
