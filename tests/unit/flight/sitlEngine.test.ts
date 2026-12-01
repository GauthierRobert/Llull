/** 13 FLT-M6 incremental engine port: the SITL session with `integrator: 'engine'` (a free body in a stepped MuJoCo session) against the local RK4. */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlSession, type SitlVehicle } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { engineContact } from '@dynamics/flight/sitl/sitlEngineBody';
import { groundPlane } from '@dynamics/flight/sitl/groundContact';
import type { PhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import type { CadDocument } from '@core/model/types';
import { quadDrone } from './flightFixture';

let engine: PhysicsEngine;
beforeAll(async () => {
  engine = await createMujocoPhysics();
});

const vehicleOf = (doc: CadDocument): SitlVehicle => {
  const compiled = compileSitlVehicle(doc, { maxRpm: 8000 }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
};

interface Reply {
  timestamp: number;
  position: number[];
  velocity: number[];
  imu: { gyro: number[]; accel_body: number[] };
  attitude: number[];
}

/** 400 Hz frames of `pwm(frame)`; the replies as parsed JSON. */
function fly(session: SitlSession, pwm: (frame: number) => number[], frames: number): Reply[] {
  const out: Reply[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: frame, pwm: pwm(frame) }));
    if ('error' in result) throw new Error(result.error);
    out.push(JSON.parse(result.reply) as Reply);
  }
  return out;
}

const maxDifference = (a: readonly number[], b: readonly number[]): number =>
  Math.max(...a.map((value, i) => Math.abs(value - (b[i] ?? 0))));

describe('SITL engine integrator', () => {
  const vehicle = vehicleOf(quadDrone());
  const hover = hoverPwm(vehicle) ?? [];

  it('free fall without thrust is z = z0 - g t^2 / 2 to 1e-9 relative', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine, groundAltitudeM: null });
    const replies = fly(session, () => [1000, 1000, 1000, 1000], 200);
    const last = replies.at(-1);
    const t = last?.timestamp ?? 0;
    expect(t).toBeCloseTo(0.5, 12);
    const drop = last?.position[2] ?? 0; // NED: down is positive
    const g = Math.abs(vehicle.gravity[2]);
    expect(drop).toBeGreaterThan(1);
    expect(Math.abs(drop - 0.5 * g * t * t) / drop).toBeLessThan(1e-9);
    session.dispose();
    session.dispose();
  });

  it('refuses the engine integrator without a stepped engine, and a changed frame length without stepping', () => {
    expect(() => createSitlSession(vehicle, { integrator: 'engine' })).toThrow(/needs a physics engine/);
    expect(() => createSitlSession(vehicle, { integrator: 'engine', engine: createReferencePhysics() })).not.toThrow();
    const session = createSitlSession(vehicle, { integrator: 'engine', engine, groundAltitudeM: null });
    fly(session, () => hover, 2);
    const refused = session.handlePacket(encodeServoPacket({ frameRate: 1000, frameCount: 2, pwm: hover }));
    expect(refused).toEqual({ error: expect.stringContaining('frame length changed') });
    expect(() => session.advance(0.004, hover)).toThrow(/frame length changed/);
    session.dispose();
  });

  it('an engine without sessions is refused when the session is made', () => {
    const bare: PhysicsEngine = {
      name: 'bare',
      simulate: () => {
        throw new Error('unused');
      },
    };
    expect(() => createSitlSession(vehicle, { integrator: 'engine', engine: bare })).toThrow(/stepped sessions/);
  });

  it.each([
    ['hover', () => hover, 1e-9],
    ['climb', () => hover.map((pwm) => pwm + 40), 1e-9],
    ['roll', (frame: number) => hover.map((pwm, i) => pwm + (frame < 100 ? (i % 2 === 0 ? 25 : -25) : 0)), 1e-2],
  ] as const)('%s agrees with the local RK4 to the integration error', (_name, pwm, tolerance) => {
    const local = createSitlSession(vehicle, { groundAltitudeM: null });
    const engined = createSitlSession(vehicle, { integrator: 'engine', engine, groundAltitudeM: null });
    const a = fly(local, pwm, 400);
    const b = fly(engined, pwm, 400);
    const [x, y] = [a.at(-1), b.at(-1)];
    expect(Math.abs(y?.position[2] ?? 0)).toBeGreaterThan(_name === 'climb' ? 0.5 : 0);
    const positionGap = maxDifference(x?.position ?? [], y?.position ?? []);
    const velocityGap = maxDifference(x?.velocity ?? [], y?.velocity ?? []);
    const attitudeGap = maxDifference(x?.attitude ?? [], y?.attitude ?? []);
    expect(positionGap).toBeLessThan(tolerance);
    expect(velocityGap).toBeLessThan(tolerance);
    expect(attitudeGap).toBeLessThan(tolerance);
    engined.dispose();
  });

  it('rests on the ground plane and takes off from it', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine });
    const rest = fly(session, () => [1000, 1000, 1000, 1000], 80);
    expect(Math.abs(rest.at(-1)?.position[2] ?? 1)).toBeLessThan(1e-6);
    expect(Math.abs(rest.at(-1)?.velocity[2] ?? 1)).toBeLessThan(1e-6);
    expect(rest.at(-1)?.imu.accel_body[2]).toBeCloseTo(-Math.abs(vehicle.gravity[2]), 6);
    const lift = fly(session, () => hover.map((pwm) => pwm + 60), 200).at(-1);
    expect(lift?.position[2]).toBeLessThan(-0.05);
    session.dispose();
  });

  it('slides down a slope with friction and rolling resistance like the local contact (stuck below the friction angle)', () => {
    const slope = { angleDeg: 20, downhillDeg: 0 };
    const stopped = [1000, 1000, 1000, 1000];
    for (const [friction, rolling] of [
      [0.1, 0.02],
      [0.2, 0],
      [0.9, 0],
    ] as const) {
      const options = { groundSlope: slope, groundFriction: friction, rollingResistance: rolling };
      const local = fly(createSitlSession(vehicle, options), () => stopped, 200).at(-1);
      const engined = createSitlSession(vehicle, { ...options, integrator: 'engine', engine });
      const moved = fly(engined, () => stopped, 200).at(-1);
      const travel = Math.hypot(...(local?.position ?? [0]));
      expect(maxDifference(local?.position ?? [], moved?.position ?? [])).toBeLessThan(0.02 * Math.max(travel, 0.1));
      expect(friction === 0.9 ? travel : 1).toBeLessThan(1e-6 + (friction === 0.9 ? 0 : 1));
      engined.dispose();
    }
  });

  it('lands from 0.2 m without a rebound and ends at rest on the plane', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine, groundAltitudeM: vehicle.start[2] - 0.2 });
    const replies = fly(session, () => [1000, 1000, 1000, 1000], 200);
    const heights = replies.map((reply) => 0.2 - (reply.position[2] ?? 0));
    const touch = heights.findIndex((height) => height <= 1e-6);
    expect(touch).toBeGreaterThan(0);
    expect(Math.max(...heights.slice(touch))).toBeLessThan(1e-3);
    expect(Math.abs(heights.at(-1) ?? 1)).toBeLessThan(1e-6);
    expect(Math.abs(replies.at(-1)?.velocity[2] ?? 1)).toBeLessThan(1e-6);
    session.dispose();
  });

  it('a slide is never reversed by the slip force: rolling resistance is capped at the force that stops it, and a pull just above mu g slips', () => {
    const plane = groundPlane(vehicle.start, vehicle.start[2], undefined);
    const rest = { position: vehicle.start, orientation: [1, 0, 0, 0] as const, bodyRate: [0, 0, 0] as const };
    const h = 0.001;
    const g = Math.abs(vehicle.gravity[2]);
    const none = { force: [0, 0, 0] as const, moment: [0, 0, 0] as const };
    // sliding at 1 cm/s with a huge rolling coefficient: the deceleration is the one that stops it in a step (10 m/s2), not (mu + C_rr) g
    const sliding = engineContact(vehicle, plane, { ...rest, velocity: [0.01, 0, 0] }, none, 0.6, 5, h);
    expect(sliding?.force[0]).toBeCloseTo(-vehicle.massKg * 10, 6);
    // at rest, pulled sideways by 1.01 mu g: it slips, and the net acceleration along the pull stays positive and small
    const pull = { force: [vehicle.massKg * 0.6 * g * 1.01, 0, 0] as const, moment: [0, 0, 0] as const };
    const slipping = engineContact(vehicle, plane, { ...rest, velocity: [0, 0, 0] }, pull, 0.6, 0, h);
    const net = ((slipping?.force[0] ?? 0) + pull.force[0]) / vehicle.massKg;
    expect(net).toBeGreaterThan(0);
    expect(net).toBeLessThan(0.02 * 0.6 * g + 1e-9);
  });

  it('a lost engine session is an error reply, not a crash; the session refuses until restart; dispose is final', () => {
    let broken = false;
    const failing: PhysicsEngine = {
      name: 'failing',
      simulate: engine.simulate,
      session: (model, timestep) => {
        const real = engine.session?.(model, timestep);
        if (real === undefined) throw new Error('no session');
        return {
          ...real,
          advance: (durationS, inputs) => {
            if (broken) throw new Error('engine blew up');
            real.advance(durationS, inputs);
          },
        };
      },
    };
    const session = createSitlSession(vehicle, { integrator: 'engine', engine: failing, groundAltitudeM: null });
    const packet = (frameCount: number): Uint8Array => encodeServoPacket({ frameRate: 400, frameCount, pwm: hover });
    expect('reply' in session.handlePacket(packet(0))).toBe(true);
    broken = true;
    expect(session.handlePacket(packet(1))).toEqual({ error: expect.stringContaining('physics engine failed: engine blew up') });
    expect(session.handlePacket(packet(2))).toEqual({ error: expect.stringContaining('engine blew up') });
    broken = false;
    expect(session.handlePacket(packet(3))).toEqual({ error: expect.stringContaining('engine blew up') }); // refused until restart
    expect('reply' in session.handlePacket(packet(0))).toBe(true); // a lower frame count restarts the vehicle
    session.dispose();
    expect(session.handlePacket(packet(5))).toEqual({ error: expect.stringContaining('disposed') });
    expect(() => session.advance(0.0025, hover)).toThrow(/disposed/);
  });

  it('restart returns to the start pose with a new engine session', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine, groundAltitudeM: null });
    fly(session, () => hover, 20);
    session.restart();
    const again = fly(session, () => hover, 1)[0];
    expect(again?.timestamp).toBeCloseTo(0.0025, 12);
    expect(Math.abs(again?.position[2] ?? 1)).toBeLessThan(1e-4);
    session.dispose();
  });
});

describe('SITL default integrator', () => {
  it('local_rk4 is the default and needs no engine', () => {
    const vehicle = vehicleOf(quadDrone());
    const hover = hoverPwm(vehicle) ?? [];
    const a = fly(createSitlSession(vehicle, { groundAltitudeM: null }), () => hover, 50);
    const b = fly(createSitlSession(vehicle, { groundAltitudeM: null, integrator: 'local_rk4' }), () => hover, 50);
    expect(b).toEqual(a);
  });
});
