/** ArduPilot JSON SITL session (13 FLT M6): wire format, NED / FRD frame conventions, hover equilibrium and the sign of roll, pitch and yaw. */
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlSession, type SitlVehicle } from '@dynamics/index';
import { encodeServoPacket, parseServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { eulerFromNedQuaternion, quaternionToNed, worldToNed } from '@dynamics/flight/sitl/sitlFrames';
import { G, quadDrone } from './flightFixture';

interface Reply {
  timestamp: number;
  imu: { gyro: number[]; accel_body: number[] };
  position: number[];
  velocity: number[];
  attitude: number[];
}

function vehicle(): SitlVehicle {
  const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
}

/** Outputs 1..4 = r1..r4 (sorted ids): r1 front-right, r2 rear-left, r3 front-left, r4 rear-right. */
function fly(session: SitlSession, pwm: number[], from: number, frames: number): Reply {
  let reply: Reply | null = null;
  for (let i = 0; i < frames; i++) {
    const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: from + i, pwm }));
    if ('error' in result) throw new Error(result.error);
    expect(result.reply.startsWith('\n{')).toBe(true);
    reply = JSON.parse(result.reply) as Reply;
  }
  if (reply === null) throw new Error('no frame');
  return reply;
}

describe('ArduPilot JSON wire format', () => {
  it('round-trips a 16 and a 32 channel servo packet', () => {
    const frame = { frameRate: 400, frameCount: 70000, pwm: Array.from({ length: 16 }, (_, i) => 1000 + i) };
    expect(parseServoPacket(encodeServoPacket(frame))).toEqual(frame);
    const wide = { ...frame, pwm: Array.from({ length: 32 }, (_, i) => 1100 + i) };
    expect(encodeServoPacket(wide).byteLength).toBe(72);
    expect(parseServoPacket(encodeServoPacket(wide))).toEqual(wide);
  });

  it('refuses short packets, unknown magic, wrong length and frame rate 0', () => {
    expect(parseServoPacket(new Uint8Array(4))).toHaveProperty('error');
    const good = encodeServoPacket({ frameRate: 400, frameCount: 1, pwm: [1000] });
    expect(parseServoPacket(good.subarray(0, 20))).toHaveProperty('error');
    const bad = good.slice();
    bad[0] = 1;
    expect(parseServoPacket(bad)).toHaveProperty('error');
    expect(parseServoPacket(encodeServoPacket({ frameRate: 0, frameCount: 1, pwm: [1000] }))).toHaveProperty('error');
  });
});

describe('frame conventions', () => {
  it('maps world (X north, Y west, Z up) to NED and a quaternion to its FRD -> NED form', () => {
    expect(worldToNed([1, 2, 3])).toEqual([1, -2, -3]);
    // nose up 10 deg: rotation about body +y (FLU) by -10 deg (right-hand: +y tilts the nose down)
    const a = (-10 * Math.PI) / 180;
    const euler = eulerFromNedQuaternion(quaternionToNed([Math.cos(a / 2), 0, Math.sin(a / 2), 0]));
    expect(euler.pitch).toBeCloseTo((10 * Math.PI) / 180, 12);
    expect(euler.roll).toBeCloseTo(0, 12);
    // left turn (+z in Z-up) is a negative heading change in NED
    const b = (30 * Math.PI) / 180;
    expect(eulerFromNedQuaternion(quaternionToNed([Math.cos(b / 2), 0, 0, Math.sin(b / 2)])).yaw).toBeCloseTo(-b, 12);
    // right wing down (+x rotation in FLU is the left side rising) is positive roll
    expect(eulerFromNedQuaternion(quaternionToNed([Math.cos(b / 2), Math.sin(b / 2), 0, 0])).roll).toBeCloseTo(b, 12);
  });
});

describe('SITL session', () => {
  it('hovers at the trim PWM: accelerometer -g on z (FRD), no drift, timestamps monotone, frame echoed', () => {
    const v = vehicle();
    const trim = hoverPwm(v);
    expect(trim).not.toBeNull();
    const session = createSitlSession(v, { groundAltitudeM: null });
    // PWM is whole microseconds on the wire: 1 us = 0.1 % of the throttle range, so the nearest integer holds the weight to ~0.2 %
    const pwm = [...(trim ?? []).map((p) => Math.round(p)), ...Array(12).fill(1000)];
    let last = 0;
    let reply = fly(session, pwm, 0, 1);
    for (let i = 1; i <= 400; i++) {
      reply = fly(session, pwm, i, 1);
      expect(reply.timestamp).toBeGreaterThan(last);
      last = reply.timestamp;
    }
    expect(last).toBeCloseTo(401 / 400, 9);
    expect(reply.imu.accel_body[2]).toBeCloseTo(-G, 1);
    expect(Math.abs(reply.imu.accel_body[0] ?? 1)).toBeLessThan(1e-6);
    expect(Math.abs(reply.position[2] ?? 1)).toBeLessThan(0.02);
    expect(Math.abs(reply.velocity[2] ?? 1)).toBeLessThan(0.05);
    for (const g of reply.imu.gyro) expect(Math.abs(g)).toBeLessThan(1e-6);
    expect(Object.keys(reply).sort()).toEqual(['attitude', 'imu', 'position', 'timestamp', 'velocity']);
  });

  it('the trim PWM brackets equilibrium: one microsecond below sinks, one above climbs', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const at = (offset: number): number =>
      fly(
        createSitlSession(v, { groundAltitudeM: null }),
        trim.map((p) => Math.floor(p) + offset),
        0,
        400,
      ).velocity[2] ?? 0;
    expect(at(0)).toBeGreaterThan(0);
    expect(at(1)).toBeLessThan(0);
  });

  it('resends the previous reply for a repeated frame count, and restarts when the counter goes back', () => {
    const v = vehicle();
    const session = createSitlSession(v, { groundAltitudeM: null });
    const pwm = hoverPwm(v) ?? [];
    const a = fly(session, pwm, 10, 1);
    const again = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: 10, pwm }));
    expect('reply' in again && JSON.parse(again.reply)).toEqual(a);
    const restart = fly(session, pwm, 0, 1);
    expect(restart.timestamp).toBeCloseTo(1 / 400, 12);
    expect(session.handlePacket(new Uint8Array(3))).toHaveProperty('error');
  });

  it('rolls right (positive roll, gyro x) when the left rotors speed up', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const session = createSitlSession(v, { groundAltitudeM: null });
    // outputs: r1 FR, r2 RL, r3 FL, r4 RR -> left = r2, r3
    const reply = fly(session, [trim[0] ?? 0, (trim[1] ?? 0) + 40, (trim[2] ?? 0) + 40, trim[3] ?? 0], 0, 120);
    expect(reply.imu.gyro[0]).toBeGreaterThan(0.05);
    expect(reply.attitude[0]).toBeGreaterThan(0.005);
    expect(Math.abs(reply.attitude[1] ?? 1)).toBeLessThan(1e-3);
  });

  it('pitches nose up (positive pitch, gyro y) when the front rotors speed up', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const session = createSitlSession(v, { groundAltitudeM: null });
    const reply = fly(session, [(trim[0] ?? 0) + 40, trim[1] ?? 0, (trim[2] ?? 0) + 40, trim[3] ?? 0], 0, 120);
    expect(reply.imu.gyro[1]).toBeGreaterThan(0.05);
    expect(reply.attitude[1]).toBeGreaterThan(0.005);
    expect(Math.abs(reply.attitude[0] ?? 1)).toBeLessThan(1e-3);
  });

  it('yaws clockwise from above (positive yaw, gyro z) when the counter-clockwise rotors speed up', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const session = createSitlSession(v, { groundAltitudeM: null });
    // r1, r2 are ccw
    const reply = fly(session, [(trim[0] ?? 0) + 40, (trim[1] ?? 0) + 40, trim[2] ?? 0, trim[3] ?? 0], 0, 200);
    expect(reply.imu.gyro[2]).toBeGreaterThan(0.005);
    expect(reply.attitude[2]).toBeGreaterThan(0.0005);
  });

  it('climbs with all rotors up (NED velocity down is negative) and sits on the ground at idle', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const up = createSitlSession(v, { groundAltitudeM: null });
    expect(
      fly(
        up,
        trim.map((p) => p + 60),
        0,
        100,
      ).velocity[2],
    ).toBeLessThan(-0.5);
    const ground = createSitlSession(v);
    const idle = fly(ground, [1000, 1000, 1000, 1000], 0, 100);
    expect(idle.position[2]).toBe(0);
    expect(idle.imu.accel_body[2]).toBeCloseTo(-G, 9);
    const lift = fly(
      ground,
      trim.map((p) => p + 80),
      100,
      400,
    );
    expect(lift.position[2]).toBeLessThan(-0.1);
  });

  it('reports the quaternion form on request', () => {
    const v = vehicle();
    const session = createSitlSession(v, { attitude: 'quaternion', groundAltitudeM: null });
    const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: 0, pwm: hoverPwm(v) ?? [] }));
    const parsed = 'reply' in result ? (JSON.parse(result.reply) as { quaternion: number[] }) : null;
    expect(parsed?.quaternion?.[0]).toBeCloseTo(1, 9);
  });

  it('refuses a document without rotors and rotors with no maximum speed', () => {
    expect(compileSitlVehicle(quadDrone(), {}, null)).toHaveProperty('error');
    expect(compileSitlVehicle(quadDrone(), { maxRpm: 8000, rotorIds: ['r1', 'nope'] }, null)).toHaveProperty('error');
  });
});
