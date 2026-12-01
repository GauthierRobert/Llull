/** SITL `integrator: 'engine'` on the reference engine (a free body in its stepped session): the local RK4 and MuJoCo as oracles. */
import { beforeAll, describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlSession } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import type { PhysicsEngine } from '@core/dynamics/physicsEngine';
import { createMujocoPhysics } from '@physics-mujoco/mujocoPhysics';
import { createReferencePhysics } from '@physics-reference/referencePhysics';
import { quadDrone } from './flightFixture';

let mujoco: PhysicsEngine;
beforeAll(async () => {
  mujoco = await createMujocoPhysics();
});
const reference = createReferencePhysics();

const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
if ('error' in compiled) throw new Error(compiled.error);
const vehicle = compiled;
const hover = hoverPwm(vehicle) ?? [];

interface Reply {
  timestamp: number;
  position: number[];
  velocity: number[];
  attitude: number[];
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

/** Largest component difference; `wrap` folds it into (-pi, pi] (Euler angles at the +-pi seam). */
const gap = (a: readonly number[] | undefined, b: readonly number[] | undefined, wrap = false): number =>
  Math.max(
    ...(a ?? [Number.NaN]).map((value, i) => {
      const difference = value - (b?.[i] ?? Number.NaN);
      return Math.abs(wrap ? Math.atan2(Math.sin(difference), Math.cos(difference)) : difference);
    }),
  );

describe('SITL engine integrator on the reference engine', () => {
  it('free fall is z = z0 - g t^2 / 2 to 1e-9 relative', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine: reference, groundAltitudeM: null });
    const last = fly(session, () => [1000, 1000, 1000, 1000], 200).at(-1);
    const t = last?.timestamp ?? 0;
    const drop = last?.position[2] ?? 0;
    expect(Math.abs(drop - 0.5 * Math.abs(vehicle.gravity[2]) * t * t) / drop).toBeLessThan(1e-9);
    session.dispose();
  });

  it.each([
    ['hover', () => hover],
    ['climb', () => hover.map((pwm) => pwm + 40)],
    ['roll', (frame: number) => hover.map((pwm, i) => pwm + (frame < 100 ? (i % 2 === 0 ? 25 : -25) : 0))],
  ] as const)('%s agrees with MuJoCo and (to the RK4 error) with the local integrator', (_name, pwm) => {
    const runs = [
      fly(createSitlSession(vehicle, { groundAltitudeM: null }), pwm, 400).at(-1),
      fly(createSitlSession(vehicle, { integrator: 'engine', engine: mujoco, groundAltitudeM: null }), pwm, 400).at(-1),
      fly(createSitlSession(vehicle, { integrator: 'engine', engine: reference, groundAltitudeM: null }), pwm, 400).at(-1),
    ];
    const [local, other, ours] = runs;
    for (const field of ['position', 'velocity', 'attitude'] as const) {
      const wrap = field === 'attitude';
      expect(gap(ours?.[field], other?.[field], wrap)).toBeLessThan(1e-6);
      expect(gap(ours?.[field], local?.[field], wrap)).toBeLessThan(_name === 'roll' ? 1e-2 : 1e-9);
    }
    expect(gap(ours?.imu.gyro, other?.imu.gyro)).toBeLessThan(1e-6);
  });

  it('rests on the plane, takes off, and lands from 0.2 m without a rebound', () => {
    const session = createSitlSession(vehicle, { integrator: 'engine', engine: reference });
    const rest = fly(session, () => [1000, 1000, 1000, 1000], 80).at(-1);
    expect(Math.abs(rest?.position[2] ?? 1)).toBeLessThan(1e-6);
    expect(rest?.imu.accel_body[2]).toBeCloseTo(-Math.abs(vehicle.gravity[2]), 6);
    expect(fly(session, () => hover.map((pwm) => pwm + 60), 200).at(-1)?.position[2]).toBeLessThan(-0.05);
    session.dispose();
    const landing = createSitlSession(vehicle, { integrator: 'engine', engine: reference, groundAltitudeM: vehicle.start[2] - 0.2 });
    const heights = fly(landing, () => [1000, 1000, 1000, 1000], 200).map((reply) => 0.2 - (reply.position[2] ?? 0));
    const touch = heights.findIndex((height) => height <= 1e-6);
    expect(touch).toBeGreaterThan(0);
    expect(Math.max(...heights.slice(touch))).toBeLessThan(1e-3);
    landing.dispose();
  });
});
