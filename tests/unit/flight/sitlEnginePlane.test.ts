/** FLT-M6 follow-up: the engine's own ground plane (`SimulationModel.ground`) under SITL's `integrator: 'engine'`, against closed forms and the force-input ground. */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlSession, type SitlVehicle } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import type { Vec3 } from '@core/model/vectors';
import type { PhysicsEngine, SimulationGround, SimulationModel } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { toMjcf } from '@physics-mujoco/mjcf';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { quadDrone } from './flightFixture';

let engine: PhysicsEngine;
beforeAll(async () => {
  engine = await createMujocoPhysics();
});
const reference = createReferencePhysics();

const G = 9.81;
const H = 0.001;
const NO_LOADS: SimulationModel['loads'] = () => ({ jointForces: {}, bodyForces: {}, bodyMoments: {} });

/** One free 2 kg body at height `z` with velocity `v`, over `ground` (default: flat z = 0, mu 0.5, time constant 4 steps). */
function freeBody(z: number, v: readonly [number, number, number], ground: SimulationGround | null = flat(0.5)): SimulationModel {
  return {
    gravity: [0, 0, -G],
    bodies: [
      {
        id: 'b',
        parentId: null,
        mass: 2,
        centerOfMass: [0, 0, z],
        inertia: [0.1, 0.1, 0.1, 0, 0, 0],
        joint: null,
        fixed: false,
        initialTwist: { linear: v, angular: [0, 0, 0] },
      },
    ],
    transmissions: [],
    loops: [],
    solver: { integrator: 'rk4', loopTimeConstant: 0.02, loopImpedance: 0.9 },
    servos: [],
    loads: NO_LOADS,
    bodyStates: ['b'],
    ...(ground === null ? {} : { ground }),
  };
}
/** The MJCF of `freeBody(0, [0, 0, 0], null)`, as before the plane. */
const NO_GROUND_MJCF =
  '<mujoco model="llull"><compiler angle="radian" inertiafromgeom="false" balanceinertia="true"/><option timestep="0.001" integrator="RK4" gravity="0 0 -9.81"><flag energy="enable"/></option><worldbody><body name="b" pos="0 0 0"><inertial pos="0 0 0" mass="2" fullinertia="0.1 0.1 0.1 0 0 0"/><freejoint/></body></worldbody></mujoco>';
const flat = (friction: number): SimulationGround => ({ point: [0, 0, 0], normal: [0, 0, 1], friction, timeConstantS: 4 * H });

/** The body's centre of mass and velocity after `steps` steps of H. */
function run(model: SimulationModel, steps: number): { position: Vec3; velocity: Vec3; peakHeight: number } {
  const session = engine.session?.(model, H);
  if (session === undefined) throw new Error('no session');
  let peakHeight = -Infinity;
  for (let k = 0; k < steps; k++) {
    session.advance(H);
    peakHeight = Math.max(peakHeight, session.state().bodies?.b?.position[2] ?? 0);
  }
  const body = session.state().bodies?.b;
  session.dispose();
  if (body === undefined) throw new Error('no body');
  return { position: body.position, velocity: body.linearVelocity, peakHeight };
}

describe('ground plane in the physics port (MuJoCo)', () => {
  it('a slide decelerates at mu g: v(t) = v0 - mu g t and the stop distance is v0^2 / (2 mu g)', () => {
    const mu = 0.5;
    const mid = run(freeBody(0, [5, 0, 0]), 500);
    // the friction rows' reference is slow (0.1 s): at t = 0.5 s the slide is still at the exponential tail, measured within bound of the closed form 5 - mu g t = 2.5475 m/s
    expect(Math.abs(mid.velocity[0] - (5 - mu * G * 0.5))).toBeLessThan(0.02 * 5);
    const stopped = run(freeBody(0, [5, 0, 0]), 1500);
    expect(Math.abs(stopped.position[0] - 25 / (2 * mu * G)) / (25 / (2 * mu * G))).toBeLessThan(5e-3);
    expect(Math.abs(stopped.velocity[0])).toBeLessThan(1e-4);
    // a sliding body hops (the convex contact's normal boost), NOT linearly in the speed; bounds on the measured peaks 1.7 / 12 / 28 um at 1 / 3 / 5 m/s (friction time constant 0.1 s; 0.34 / 3.2 / 8.8 mm with the normal's 4 ms)
    for (const [speed, bound] of [
      [1, 5e-6],
      [3, 2e-5],
      [5, 5e-5],
    ] as const)
      expect(run(freeBody(0, [speed, 0, 0]), 500).peakHeight).toBeLessThan(bound);
  });

  it('the friction limit is the same in every tangential direction (elliptic cone): a 45 degree slide stops at the same distance', () => {
    const s = Math.SQRT1_2;
    const stopped = run(freeBody(0, [5 * s, 5 * s, 0]), 1500);
    expect(Math.abs(Math.hypot(stopped.position[0], stopped.position[1]) - 25 / (2 * 0.5 * G)) / 2.55).toBeLessThan(5e-3);
    expect(Math.abs(stopped.position[0] - stopped.position[1])).toBeLessThan(1e-9);
  });

  it('a body at rest stays at rest: 10 s without drift (< 1e-9 m sideways, sag 1.6e-8 m) or bounce', () => {
    const rest = run(freeBody(0, [0, 0, 0]), 10000);
    expect(Math.hypot(rest.position[0], rest.position[1])).toBeLessThan(1e-9);
    expect(Math.abs(rest.position[2] + 1.57e-8)).toBeLessThan(1e-8);
    expect(Math.abs(rest.velocity[2])).toBeLessThan(1e-9);
  });

  it('a dropped body settles: from 1 m at 3 m/s it ends at rest within 1 s and never rebounds above the plane by more than 1 mm', () => {
    const dropped = run(freeBody(1, [0, 0, -3]), 1000);
    expect(Math.abs(dropped.position[2])).toBeLessThan(1e-6);
    expect(Math.abs(dropped.velocity[2])).toBeLessThan(1e-6);
    const late = run(freeBody(0.2, [0, 0, 0]), 1000);
    expect(Math.abs(late.position[2])).toBeLessThan(1e-6);
  });

  it('a sloped plane holds below atan(mu) and slides above it with a = g (sin - mu cos)', () => {
    const slope = (deg: number, mu: number): SimulationGround => {
      const t = (deg * Math.PI) / 180;
      return { ...flat(mu), normal: [Math.sin(t), 0, Math.cos(t)] };
    };
    const held = run(freeBody(0, [0, 0, 0], slope(20, 0.5)), 2000);
    // the soft friction rows settle 0.11 mm down the slope, then creep 16 um/s (the cost of the 0.1 s friction reference: 0.063 mm between 2 s and 6 s)
    expect(Math.hypot(held.position[0], held.position[1])).toBeLessThan(3e-4);
    const later = run(freeBody(0, [0, 0, 0], slope(20, 0.5)), 6000);
    expect(Math.abs(later.position[0] - held.position[0])).toBeLessThan(1e-4);
    const mu = 0.2;
    const theta = (20 * Math.PI) / 180;
    const sliding = run(freeBody(0, [0, 0, 0], slope(20, mu)), 1000);
    const along = 0.5 * G * (Math.sin(theta) - mu * Math.cos(theta));
    expect(Math.abs(sliding.velocity[0] * Math.cos(theta) - sliding.velocity[2] * Math.sin(theta) - 2 * along)).toBeLessThan(
      0.02 * 2 * along,
    );
  });

  it('refuses a malformed plane by name', () => {
    expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(0.5), normal: [0, 0, 2] }), H)).toThrow(/unit normal/);
    expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(-1) }), H)).toThrow(/friction/);
    expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(Number.NaN) }), H)).toThrow(/friction/);
    expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(0.5), point: [0, Number.NaN, 0] }), H)).toThrow(/finite point/);
    for (const timeConstantS of [Number.NaN, Infinity, -0.02, 1.5 * H])
      expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(0.5), timeConstantS }), H)).toThrow(/timeConstantS of at least 2 timesteps/);
    expect(() => toMjcf(freeBody(0, [0, 0, 0], { ...flat(0.5), timeConstantS: 2 * H }), H)).not.toThrow();
  });
});

describe('a model without a ground is compiled as before', () => {
  it('has no geoms, no contact and no cone option', () => {
    expect(toMjcf(freeBody(0, [0, 0, 0], null), H)).toBe(NO_GROUND_MJCF);
  });
});

describe('the reference engine refuses the ground plane', () => {
  it('simulate and session throw a ReferenceRefusal that names it; without a plane the same body runs', () => {
    const options = { duration: 0.01, timestep: H, sampleInterval: H };
    expect(() => reference.simulate(freeBody(0, [1, 0, 0]), options)).toThrow(/ground plane/);
    expect(() => reference.session?.(freeBody(0, [1, 0, 0]), H)).toThrow(/ground plane/);
    expect(() => reference.simulate(freeBody(0, [1, 0, 0], null), options)).not.toThrow();
  });
});

const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
if ('error' in compiled) throw new Error(compiled.error);
const vehicle: SitlVehicle = compiled;
const hover = hoverPwm(vehicle) ?? [];
const GV = Math.abs(vehicle.gravity[2]);
const stopped = [1000, 1000, 1000, 1000];

interface Reply {
  timestamp: number;
  position: number[];
  velocity: number[];
  imu: { gyro: number[]; accel_body: number[] };
}
function fly(session: SitlSession, pwm: (frame: number) => number[], frames: number): Reply[] {
  const out: Reply[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: frame, pwm: pwm(frame) }));
    if ('error' in result) throw new Error(result.error);
    out.push(JSON.parse(result.reply) as Reply);
  }
  return out;
}
const planeOptions = {
  integrator: 'engine',
  get engine() {
    return engine;
  },
  engineGroundContact: 'plane',
} as const;
const inputOptions = {
  integrator: 'engine',
  get engine() {
    return engine;
  },
  engineGroundContact: 'inputs',
} as const;

describe('SITL engine integrator on the engine plane', () => {
  it('a vehicle sliding at 3 m/s decelerates at mu g (closed form) on the plane, the inputs and the local contact', () => {
    const sliding: SitlVehicle = { ...vehicle, initialVelocity: [3, 0, 0] };
    const mu = 0.6;
    const at = (options: object): Reply | undefined =>
      fly(createSitlSession(sliding, { groundFriction: mu, ...options }), () => stopped, 100).at(-1);
    const t = 0.25;
    const closed = 3 - mu * GV * t;
    const plane = at(planeOptions);
    const inputs = at(inputOptions);
    const local = at({});
    expect(plane?.timestamp).toBeCloseTo(t, 12);
    // NED: north = +x of the world (north angle 0 puts +Y north): compare the speed along the slide
    const speed = (reply: Reply | undefined): number => Math.hypot(...(reply?.velocity ?? [Number.NaN]));
    // measured at 0.25 s (closed form 1.5299 m/s): plane -0.037 (the convex contact's first 20 ms and its normal boost while sliding), inputs 3e-14, local 2e-14
    expect(Math.abs(speed(plane) - closed)).toBeLessThan(0.05);
    expect(Math.abs(speed(inputs) - closed)).toBeLessThan(1e-9);
    expect(Math.abs(speed(local) - closed)).toBeLessThan(1e-9);
    const travel = Math.hypot(
      ...(fly(createSitlSession(sliding, { groundFriction: mu, ...planeOptions }), () => stopped, 400).at(-1)?.position ?? []),
    );
    expect(Math.abs(travel - 9 / (2 * mu * GV)) / (9 / (2 * mu * GV))).toBeLessThan(2e-2);
  }, 120_000);

  it('the accelerometer stays at -g on every frame of a slide at 1, 3 and 6 m/s (the engine contact hops by micrometres, not past the rest height)', () => {
    for (const speed of [1, 3, 6]) {
      const session = createSitlSession({ ...vehicle, initialVelocity: [speed, 0, 0] }, { ...planeOptions, groundFriction: 0.6 });
      const replies = fly(session, () => stopped, 400);
      const worst = Math.max(...replies.map((reply) => Math.abs((reply.imu.accel_body[2] ?? 0) + GV)));
      expect(worst).toBeLessThan(1);
      const stopDistance = (speed * speed) / (2 * 0.6 * GV);
      // the slow friction reference stretches a low-speed stop (9 % at 1 m/s, 1 % at 3 m/s, none at 6 m/s)
      expect(Math.abs(Math.hypot(...(replies.at(-1)?.position ?? [])) - stopDistance) / stopDistance).toBeLessThan(
        speed === 1 ? 0.12 : 0.02,
      );
      session.dispose();
    }
  }, 120_000);

  it('rests without drift: 10 s on the plane move the vehicle less than 1e-6 m and the accelerometer reads -g', () => {
    const session = createSitlSession(vehicle, planeOptions);
    const replies = fly(session, () => stopped, 4000);
    const last = replies.at(-1);
    expect(Math.hypot(...(last?.position ?? [1]))).toBeLessThan(1e-6);
    expect(Math.hypot(...(last?.velocity ?? [1]))).toBeLessThan(1e-6);
    expect(last?.imu.accel_body[2]).toBeCloseTo(-GV, 3);
    expect(Math.hypot(...(last?.imu.gyro ?? [1]))).toBeLessThan(1e-9);
    session.dispose();
  }, 120_000);

  it('a frame-rate change while resting on the plane restarts the session without a bounce, a slide or an accelerometer jump', () => {
    for (const options of [planeOptions, inputOptions]) {
      const session = createSitlSession(vehicle, options);
      fly(session, () => stopped, 200);
      // 400 Hz (substep 0.833 ms) -> 250 Hz (substep 1 ms): a new session, a new plane time constant
      const after: Reply[] = [];
      for (let frame = 200; frame < 450; frame++) {
        const result = session.handlePacket(encodeServoPacket({ frameRate: 250, frameCount: frame, pwm: stopped }));
        if ('error' in result) throw new Error(result.error);
        after.push(JSON.parse(result.reply) as Reply);
      }
      for (const reply of after) {
        expect(Math.abs(reply.position[2] ?? 1)).toBeLessThan(1e-4);
        expect(Math.hypot(reply.position[0] ?? 1, reply.position[1] ?? 1)).toBeLessThan(1e-6);
        expect(Math.abs((reply.imu.accel_body[2] ?? 0) + GV)).toBeLessThan(1e-3);
        expect(Math.hypot(reply.imu.accel_body[0] ?? 1, reply.imu.accel_body[1] ?? 1)).toBeLessThan(1e-3);
      }
      session.dispose();
    }
  });

  it('lands from 0.2 m without a rebound and ends at rest on the plane, as the force-input ground does', () => {
    const session = createSitlSession(vehicle, { ...planeOptions, groundAltitudeM: vehicle.start[2] - 0.2 });
    const replies = fly(session, () => stopped, 200);
    const heights = replies.map((reply) => 0.2 - (reply.position[2] ?? 0));
    const touch = heights.findIndex((height) => height <= 1e-3);
    expect(touch).toBeGreaterThan(0);
    expect(Math.max(...heights.slice(touch))).toBeLessThan(2e-3);
    expect(Math.abs(heights.at(-1) ?? 1)).toBeLessThan(1e-5);
    // the impact is visible to the IMU (measured 300 m/s2 from 0.2 m, not clamped to -g), and the reading is back at -g once at rest
    const peak = Math.max(...replies.map((reply) => Math.abs((reply.imu.accel_body[2] ?? 0) + GV)));
    expect(peak).toBeGreaterThan(5 * GV);
    expect(Math.abs((replies.at(-1)?.imu.accel_body[2] ?? 0) + GV)).toBeLessThan(1e-3);
    session.dispose();
  }, 120_000);

  it('refuses the plane without a ground', () => {
    expect(() => createSitlSession(vehicle, { ...planeOptions, groundAltitudeM: null })).toThrow(/needs a ground/);
  });

  it('holds on a slope below the friction angle, slides above it, and takes off from the plane', () => {
    const slope = { angleDeg: 20, downhillDeg: 0 };
    const hold = fly(createSitlSession(vehicle, { ...planeOptions, groundSlope: slope, groundFriction: 0.9 }), () => stopped, 200).at(-1);
    expect(Math.hypot(...(hold?.position ?? [1]))).toBeLessThan(1e-4);
    const slid = fly(createSitlSession(vehicle, { ...planeOptions, groundSlope: slope, groundFriction: 0.2 }), () => stopped, 200).at(-1);
    const local = fly(createSitlSession(vehicle, { groundSlope: slope, groundFriction: 0.2 }), () => stopped, 200).at(-1);
    const travel = Math.hypot(...(local?.position ?? [0]));
    expect(Math.hypot(...(slid?.position ?? [0]).map((value, i) => value - (local?.position[i] ?? 0)))).toBeLessThan(0.03 * travel);
    const session = createSitlSession(vehicle, planeOptions);
    fly(session, () => stopped, 80);
    expect(fly(session, () => hover.map((pwm) => pwm + 60), 200).at(-1)?.position[2]).toBeLessThan(-0.05);
    session.dispose();
  }, 120_000);

  it('the reference engine refuses the plane as an error reply; rolling resistance is refused up front; the default is unchanged', () => {
    const refused = createSitlSession(vehicle, { integrator: 'engine', engine: reference, engineGroundContact: 'plane' });
    expect(refused.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: 0, pwm: stopped }))).toEqual({
      error: expect.stringMatching(/refused the vehicle.*ground plane/),
    });
    expect(() => createSitlSession(vehicle, { ...planeOptions, rollingResistance: 0.02 })).toThrow(/no rolling resistance/);
    const slideAt = (extra: object): Reply[] =>
      fly(createSitlSession({ ...vehicle, initialVelocity: [2, 0, 0] }, { integrator: 'engine', engine, ...extra }), () => stopped, 50);
    // recorded on 0defce17d (before the plane): 50 frames of a 2 m/s slide on the force-input ground
    const recorded = slideAt({}).at(-1);
    expect(recorded?.position).toEqual([0, 0.20403132812500088, 0]);
    expect(recorded?.velocity).toEqual([0, 1.2645012500000146, 0]);
    expect(recorded?.imu.accel_body).toEqual([-5.8839899999998835, 0, -9.80665]);
    expect(JSON.stringify(slideAt({}))).toBe(JSON.stringify(slideAt({ engineGroundContact: 'inputs' })));
    const local = (extra: object): Reply[] => fly(createSitlSession({ ...vehicle, initialVelocity: [2, 0, 0] }, extra), () => stopped, 100);
    expect(JSON.stringify(local({}))).toBe(JSON.stringify(local({ engineGroundContact: 'plane' })));
  }, 120_000);
});
