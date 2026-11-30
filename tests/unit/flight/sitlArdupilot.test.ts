/** ArduPilot JSON SITL session (13 FLT M6): wire format, NED / FRD frame conventions, hover equilibrium and the sign of roll, pitch and yaw. */
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createSitlSession, hoverPwm, type SitlSession, type SitlVehicle } from '@dynamics/index';
import { encodeServoPacket, parseServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { bodyToFrd, eulerFromNedQuaternion, nedFrame, worldAngleOfBearing } from '@dynamics/flight/sitl/sitlFrames';
import { inverseInertia } from '@dynamics/flight/sitl/rigidBody';
import { execute } from '@core/commands/registry';
import { G, airframe, quadDrone, rotorParams, step } from './flightFixture';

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
  const deg = (d: number): number => (d * Math.PI) / 180;
  const about = (axis: 'x' | 'y' | 'z', angle: number): [number, number, number, number] => [
    Math.cos(angle / 2),
    axis === 'x' ? Math.sin(angle / 2) : 0,
    axis === 'y' ? Math.sin(angle / 2) : 0,
    axis === 'z' ? Math.sin(angle / 2) : 0,
  ];

  it('maps world vectors to NED from the site north angle (north = +Y rotated counter-clockwise)', () => {
    expect(nedFrame(0).worldToNed([1, 2, 3])).toEqual([2, 1, -3]);
    const turned = nedFrame(90).worldToNed([1, 2, 3]);
    [-1, 2, -3].forEach((value, i) => expect(turned[i]).toBeCloseTo(value, 12));
    expect(bodyToFrd([1, 2, 3])).toEqual([1, -2, -3]);
  });

  it('a vehicle modelled along +X faces east at north angle 0 and south at 90', () => {
    expect(eulerFromNedQuaternion(nedFrame(0).quaternionToNed([1, 0, 0, 0])).yaw).toBeCloseTo(deg(90), 12);
    expect(Math.abs(eulerFromNedQuaternion(nedFrame(90).quaternionToNed([1, 0, 0, 0])).yaw)).toBeCloseTo(deg(180), 12);
  });

  it.each([0, 90, -37])('roll right +, pitch nose up +, left turn = heading decreases (north angle %d)', (north) => {
    const frame = nedFrame(north);
    const base = eulerFromNedQuaternion(frame.quaternionToNed([1, 0, 0, 0]));
    // nose up 10 deg is a rotation of -10 deg about body +y (FLU)
    const up = eulerFromNedQuaternion(frame.quaternionToNed(about('y', deg(-10))));
    expect(up.pitch).toBeCloseTo(deg(10), 12);
    expect(up.roll).toBeCloseTo(0, 12);
    // +x rotation in FLU lifts the left side: right wing down
    const roll = eulerFromNedQuaternion(frame.quaternionToNed(about('x', deg(30))));
    expect(roll.roll).toBeCloseTo(deg(30), 12);
    expect(roll.pitch).toBeCloseTo(0, 12);
    // +z (counter-clockwise from above) turns left
    const left = eulerFromNedQuaternion(frame.quaternionToNed(about('z', deg(30))));
    const change = Math.atan2(Math.sin(left.yaw - base.yaw), Math.cos(left.yaw - base.yaw));
    expect(change).toBeCloseTo(-deg(30), 12);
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
    expect((reply.attitude[2] ?? 0) - Math.PI / 2).toBeGreaterThan(0.0005); // faces east at north angle 0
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
    const q = parsed?.quaternion ?? [];
    expect(Math.hypot(...q)).toBeCloseTo(1, 9);
    expect(q[0]).toBeCloseTo(Math.SQRT1_2, 9); // yaw 90 degrees: faces east at north angle 0
  });

  it('refuses a document without rotors and rotors with no maximum speed', () => {
    expect(compileSitlVehicle(quadDrone(), {}, null)).toHaveProperty('error');
    expect(compileSitlVehicle(quadDrone(), { maxRpm: 8000, rotorIds: ['r1', 'nope'] }, null)).toHaveProperty('error');
  });
});

describe('SITL session: ground, motor lag, north angle', () => {
  it('descends onto the ground when the motors stop: z back to 0, at rest, accelerometer -g', () => {
    const v = vehicle();
    const trim = hoverPwm(v) ?? [];
    const session = createSitlSession(v);
    const climb = fly(
      session,
      trim.map((p) => p + 80),
      0,
      200,
    );
    expect(climb.position[2]).toBeLessThan(-0.1);
    const down = fly(session, [1000, 1000, 1000, 1000], 200, 1200);
    expect(down.position[2]).toBe(0);
    expect(down.velocity).toEqual([0, 0, 0]);
    expect(down.imu.accel_body[2]).toBeCloseTo(-G, 9);
  });

  it('follows the PWM instantly without a motor lag, and through a lag otherwise', () => {
    const v = vehicle();
    const pwm = [1600, 1600, 1600, 1600];
    const instant = createSitlSession(v, { motorTimeConstantS: 0, groundAltitudeM: null });
    const lagged = createSitlSession(v, { groundAltitudeM: null });
    fly(instant, [1000, 1000, 1000, 1000], 0, 1);
    fly(lagged, [1000, 1000, 1000, 1000], 0, 1);
    const a = fly(instant, pwm, 1, 1).imu.accel_body[2] ?? 0;
    const b = fly(lagged, pwm, 1, 1).imu.accel_body[2] ?? 0;
    expect(a).toBeLessThan(b - 1); // more thrust (more negative on FRD z) at once
  });

  it('takes the site north angle of the document: the same motion reads in rotated NED axes', () => {
    const site = { latitudeDeg: 48, longitudeDeg: 2, dateTime: '2026-06-21T12:00:00Z' };
    const mk = (north: number): SitlVehicle => {
      const doc = execute(quadDrone(), 'set_site_context', { ...site, northAngleDeg: north }).document;
      const compiled = compileSitlVehicle(doc, { maxRpm: 8000 }, null);
      if ('error' in compiled) throw new Error(compiled.error);
      return compiled;
    };
    expect(mk(90).northAngleDeg).toBe(90);
    // drift along world +Y (north at angle 0, west at angle 90): a body with initial velocity
    const doc0 = quadDrone();
    const doc = step(doc0, 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1, initialVelocity: [0, 2, 0] }).doc;
    const flown = (north: number): Reply => {
      const withSite = execute(doc, 'set_site_context', { ...site, northAngleDeg: north }).document;
      const compiled = compileSitlVehicle(withSite, { maxRpm: 8000, scenarioId: 's' }, null);
      if ('error' in compiled) throw new Error(compiled.error);
      return fly(createSitlSession(compiled, { groundAltitudeM: null }), hoverPwm(compiled) ?? [], 0, 1);
    };
    expect(flown(0).velocity[0]).toBeCloseTo(2, 3);
    expect(flown(90).velocity[1]).toBeCloseTo(2, 3);
    expect(Math.abs(flown(90).velocity[0] ?? 1)).toBeLessThan(1e-3);
  });
});

describe('compileSitlVehicle', () => {
  it('uses a named scenario, refuses an unknown one', () => {
    const doc = step(quadDrone(), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1, initialVelocity: [1, 0, 0] }).doc;
    const found = compileSitlVehicle(doc, { scenarioId: 's', maxRpm: 8000 }, null);
    expect('error' in found ? found.error : found.initialVelocity).toEqual([1, 0, 0]);
    expect(compileSitlVehicle(doc, { scenarioId: 'nope', maxRpm: 8000 }, null)).toEqual({ error: "no flight scenario 'nope'" });
  });

  it('asks for the body when rotors sit on several bodies, and refuses a document without rotors', () => {
    const box = step(quadDrone(), 'add_box', { size: [50, 50, 50], position: [500, 0, 0] });
    const body = step(box.doc, 'add_rigid_body', {
      entityIds: [box.id],
      id: 'second',
      massKg: 1,
      inertiaKgM2: [0.01, 0.01, 0.01, 0, 0, 0],
    });
    const doc = step(
      body.doc,
      'add_rotor',
      rotorParams({ body: 'second', id: 'x1', thrustCoefficient: 0.1, powerCoefficient: 0.05, rpm: 5000 }),
    ).doc;
    const several = compileSitlVehicle(doc, {}, null);
    expect('error' in several && several.error).toContain('several bodies');
    expect(compileSitlVehicle(doc, { bodyId: 'second' }, null)).toHaveProperty('bodyId', 'second');
    expect(compileSitlVehicle(airframe(1, [0.01, 0.01, 0.01], [0, 0, -G]), {}, null)).toEqual({ error: 'the document has no rotors' });
  });

  it('takes the maximum rpm of the controller that flies the rotor, or of the rotor itself', () => {
    const doc = step(quadDrone(), 'add_flight_controller', { body: 'frame', maxRpm: 7000, id: 'fc' }).doc;
    const flown = compileSitlVehicle(doc, {}, null);
    expect('error' in flown ? flown.error : flown.maxRpm).toEqual([7000, 7000, 7000, 7000]);
    expect(compileSitlVehicle(quadDrone(), {}, null)).toHaveProperty('error');
  });

  it('has no inverse for a singular inertia tensor', () => {
    expect(
      inverseInertia([
        [0, 0, 0],
        [0, 0, 0],
        [0, 0, 0],
      ]),
    ).toBeNull();
    expect(
      inverseInertia([
        [2, 0, 0],
        [0, 4, 0],
        [0, 0, 8],
      ]),
    ).toEqual([
      [0.5, 0, 0],
      [0, 0.25, 0],
      [0, 0, 0.125],
    ]);
  });
});

describe('compass bearing of the downhill direction', () => {
  it('is the world direction of that compass bearing at any site north angle: bearing 0 = north, 90 = east', () => {
    for (const northAngleDeg of [0, 30, -75, 200]) {
      const frame = nedFrame(northAngleDeg);
      for (const bearing of [0, 45, 90, 180, 270, 359]) {
        const angle = (worldAngleOfBearing(northAngleDeg, bearing) * Math.PI) / 180;
        const ned = frame.worldToNed([Math.cos(angle), Math.sin(angle), 0]);
        const b = (bearing * Math.PI) / 180;
        expect(ned[0]).toBeCloseTo(Math.cos(b), 9);
        expect(ned[1]).toBeCloseTo(Math.sin(b), 9);
      }
    }
    expect(worldAngleOfBearing(0, 270)).toBe(180);
  });
});
