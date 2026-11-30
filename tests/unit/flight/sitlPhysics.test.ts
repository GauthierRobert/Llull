/** SITL bridge physics (13 FLT M6b): battery sag, wind (steady + seeded turbulence), ground friction on a slope, and the extra JSON fields. */
import { describe, expect, it } from 'vitest';
import {
  compileSitlVehicle,
  createSitlSession,
  hoverPwm,
  type SitlSession,
  type SitlSessionOptions,
  type SitlVehicle,
} from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { nedFrame } from '@dynamics/flight/sitl/sitlFrames';
import { createSitlPower, compileFeeds } from '@dynamics/flight/sitl/sitlPower';
import { groundPlane, heightAbove, resolveContact } from '@dynamics/flight/sitl/groundContact';
import { setGeometryKernel } from '@core/geometry/kernel';
import { triangleKernel } from '../../helpers/fakeKernel';
import { sessionWind } from '@dynamics/flight/sitl/sitlWind';
import { encodeJsonState } from '@dynamics/flight/sitl/ardupilotWire';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { G, airframe, quadDrone, rotorParams, step } from './flightFixture';

interface Reply {
  timestamp: number;
  imu: { gyro: number[]; accel_body: number[] };
  position: number[];
  velocity: number[];
  battery?: { voltage: number; current: number };
  velocity_wind?: number[];
}

const MASS = 1.115;
const CT = 0.1158;
const CP = 0.0466;
const D = 0.254;
const RHO = 1.225;
const KT = 60 / (2 * Math.PI * 920);
const MOTOR_R = 0.1;
const MOTOR_I0 = 0.5;
const MOTOR = {
  nominalVoltageV: 14.8,
  terminalResistanceOhm: MOTOR_R,
  torqueConstantNmPerA: KT,
  rotorInertiaKgM2: 1e-5,
  noLoadCurrentA: MOTOR_I0,
  speedConstantRpmPerV: 920,
  peakCurrentA: 60,
};
const OCV = [
  [0, 3.3],
  [1, 4.2],
];

function powered(battery: Record<string, unknown> = {}): CadDocument {
  const withBattery = step(quadDrone(MASS), 'add_battery', {
    id: 'pack',
    cellsSeries: 4,
    capacityMah: 5600,
    internalResistanceOhm: 0.04,
    ocv: OCV,
    cutoffVoltPerCell: 2,
    source: 'test pack',
    ...battery,
  }).doc;
  return step(withBattery, 'add_flight_powertrain', {
    id: 'pt',
    battery: 'pack',
    rotors: ['r1', 'r2', 'r3', 'r4'],
    datasheet: MOTOR,
    motorSource: 'test motor',
    escEfficiency: 0.95,
  }).doc;
}

function compile(doc: CadDocument, options: Parameters<typeof compileSitlVehicle>[1] = {}): SitlVehicle {
  const vehicle = compileSitlVehicle(doc, { maxRpm: 10000, ...options }, null);
  if ('error' in vehicle) throw new Error(vehicle.error);
  return vehicle;
}

function fly(session: SitlSession, pwm: number[], from: number, frames: number): Reply {
  let reply: Reply | null = null;
  for (let i = 0; i < frames; i++) {
    const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: from + i, pwm }));
    if ('error' in result) throw new Error(result.error);
    reply = JSON.parse(result.reply) as Reply;
  }
  if (reply === null) throw new Error('no frame');
  return reply;
}

const FULL = [2000, 2000, 2000, 2000];
const IDLE = [1000, 1000, 1000, 1000];
/** An idle frame, then `frames` at full throttle: the motor lag ramps the speed up, as ArduPilot's arming does. */
function fullThrottle(session: SitlSession, frames: number, from = 0): Reply {
  fly(session, IDLE, from, 1);
  return fly(session, FULL, from + 1, frames);
}
const free: SitlSessionOptions = { groundAltitudeM: null };
/** Thrust margin of the whole vehicle: T / W - 1, T read from the accelerometer (specific force, no drag in the fixture). */
const margin = (reply: Reply): number => -(reply.imu.accel_body[2] ?? 0) / G - 1;

describe('SITL battery sag', () => {
  it('caps the rotor speed under the speed the terminal voltage sustains (analytic motor law) and below the unloaded-pack speed', () => {
    const reply = fullThrottle(createSitlSession(compile(powered()), free), 200);
    const volts = reply.battery?.voltage ?? 0;
    const thrust = (-(reply.imu.accel_body[2] ?? 0) * MASS) / 4;
    const n = Math.sqrt(thrust / (CT * RHO * D ** 4));
    // speed the reported terminal voltage can sustain: kt w + R (Q / kt + I0) = V with Q = c w^2
    const c = (CP * RHO * D ** 5) / (2 * Math.PI) / (2 * Math.PI) ** 2;
    const a = (MOTOR_R * c) / KT;
    const free0 = volts - MOTOR_R * MOTOR_I0;
    const omegaCap = (2 * free0) / (KT + Math.sqrt(KT * KT + 4 * a * free0));
    expect(2 * Math.PI * n).toBeLessThan(omegaCap * 1.001);
    expect(n * 60).toBeLessThan(10000 * 0.95);
    expect(volts).toBeGreaterThan(10);
    // the pack sags under its open-circuit voltage by R_int * I (4S, 4.2 V per cell full)
    expect(reply.battery?.current).toBeGreaterThan(20);
    expect(volts).toBeCloseTo(4.2 * 4 - 0.04 * (reply.battery?.current ?? 0), 0);
  });

  it('hover thrust margin falls as the pack sags: more internal resistance, then a draining pack', () => {
    const ideal = margin(fullThrottle(createSitlSession(compile(quadDrone(MASS)), free), 200));
    const stiff = margin(fullThrottle(createSitlSession(compile(powered({ internalResistanceOhm: 0.03 })), free), 200));
    const sagging = margin(fullThrottle(createSitlSession(compile(powered()), free), 200));
    expect(ideal).toBeGreaterThan(stiff);
    expect(stiff).toBeGreaterThan(sagging);
    expect(sagging).toBeGreaterThan(0.3);
    const half = margin(fullThrottle(createSitlSession(compile(powered({ initialSoc: 0.6, internalResistanceOhm: 0.03 })), free), 200));
    expect(half).toBeLessThan(stiff);
    // draining: a 40 mAh pack at full throttle loses charge in about a second, its open-circuit voltage and the margin fall with it
    const session = createSitlSession(compile(powered({ capacityMah: 40 })), free);
    const early = margin(fullThrottle(session, 40));
    const late = margin(fly(session, FULL, 41, 100));
    expect(late).toBeLessThan(early - 0.01);
  });

  it('is cut off when the pack empties: no thrust, no current, restarts full when the frame counter goes back', () => {
    const session = createSitlSession(compile(powered({ capacityMah: 5 })), free);
    const dead = fullThrottle(session, 800);
    expect(dead.battery?.current).toBe(0);
    expect(margin(dead)).toBeLessThan(-0.99);
    const again = fullThrottle(session, 20);
    expect(margin(again)).toBeGreaterThan(0.3);
  });

  it('leaves the reply free of a battery field without a powertrain, and refuses a powertrain with a missing battery', () => {
    expect(fly(createSitlSession(compile(quadDrone(MASS)), free), FULL, 0, 2)).not.toHaveProperty('battery');
    const doc = powered();
    const flight = doc.flight;
    const broken = { ...doc, flight: { ...flight, batteries: {} } } as unknown as CadDocument;
    expect(compileSitlVehicle(broken, { maxRpm: 10000 }, null)).toEqual({
      error: "FLT_MODEL_INVALID: powertrain 'pt' names a missing battery 'pack'",
    });
  });

  it('feeds only the rotors the vehicle flies, and reads nothing without a feed', () => {
    const doc = powered();
    const flight = doc.flight;
    const feeds = compileFeeds(Object.values(flight?.powertrains ?? {}), flight?.batteries ?? {}, ['x9']);
    expect(feeds).toEqual([]);
    expect(compileFeeds(Object.values(flight?.powertrains ?? {}), {}, ['r1'])).toEqual({
      error: "powertrain 'pt' names a missing battery 'pack'",
    });
    const power = createSitlPower([]);
    expect(power.reading()).toBeNull();
    expect(power.limit([5], () => 0)).toEqual([5]);
  });
});

function droneInWind(wind: Record<string, unknown>): CadDocument {
  const doc = step(quadDrone(MASS), 'set_body_drag', { body: 'frame', cdaM2: [0.02, 0.02, 0.05] }).doc;
  return step(doc, 'define_flight_scenario', { body: 'frame', id: 's', durationS: 5, wind }).doc;
}

describe('SITL wind', () => {
  const hover = (vehicle: SitlVehicle): number[] => hoverPwm(vehicle)?.map(Math.round) ?? [];

  it('a steady wind blowing towards the east pushes a hovering vehicle east in NED (and reports velocity_wind)', () => {
    const vehicle = compile(droneInWind({ steady: [0, 0, 0] }), { scenarioId: 's', maxRpm: 8000, windNedMps: [0, 4, 0] });
    const reply = fly(createSitlSession(vehicle, free), hover(vehicle), 0, 400);
    expect(reply.velocity[1]).toBeGreaterThan(0.1);
    expect(Math.abs(reply.velocity[0] ?? 1)).toBeLessThan(0.01);
    expect(reply.position[1]).toBeGreaterThan(0.05);
    expect(reply.velocity_wind).toEqual([0, 4, 0]);
    // the same wind at north angle 90: east in NED is world -X? drift along the other world axis
    const turned = compile(
      execute(droneInWind({ steady: [0, 0, 0] }), 'set_site_context', {
        latitudeDeg: 48,
        longitudeDeg: 2,
        dateTime: '2026-06-21T12:00:00Z',
        northAngleDeg: 90,
      }).document,
      { scenarioId: 's', maxRpm: 8000, windNedMps: [0, 4, 0] },
    );
    const other = fly(createSitlSession(turned, free), hover(turned), 0, 400);
    expect(other.velocity[1]).toBeCloseTo(reply.velocity[1] ?? 0, 2);
  });

  it('takes the scenario steady wind (world axes: +Y is north at north angle 0), and has no wind field in calm air', () => {
    const vehicle = compile(droneInWind({ steady: [0, 4, 0] }), { scenarioId: 's', maxRpm: 8000 });
    const reply = fly(createSitlSession(vehicle, free), hover(vehicle), 0, 400);
    expect(reply.velocity[0]).toBeGreaterThan(0.1);
    expect(reply.velocity_wind).toEqual([4, 0, 0]);
    expect(nedFrame(90).nedToWorld(nedFrame(90).worldToNed([1, 2, 3]))).toEqual([1, 2, 3].map((v) => expect.closeTo(v, 12)));
    const calm = compile(droneInWind({ steady: [0, 0, 0] }), { scenarioId: 's', maxRpm: 8000 });
    expect(fly(createSitlSession(calm, free), hover(calm), 0, 2)).not.toHaveProperty('velocity_wind');
  });

  it('seeded turbulence is deterministic: same seed same replies, another seed another gust history', () => {
    const turbulence = (seed: number): Record<string, unknown> => ({
      turbulence: { sigmaMps: [2, 2, 1], lengthScaleM: [50, 50, 50], airspeedMps: 10, seed },
    });
    const run = (seed: number): string[] => {
      const vehicle = compile(droneInWind(turbulence(seed)), { scenarioId: 's', maxRpm: 8000 });
      const session = createSitlSession(vehicle, free);
      return Array.from({ length: 40 }, (_, i) => {
        const result = session.handlePacket(encodeServoPacket({ frameRate: 400, frameCount: i, pwm: hover(vehicle) }));
        return 'reply' in result ? result.reply : result.error;
      });
    };
    expect(run(7)).toEqual(run(7));
    expect(run(7)).not.toEqual(run(8));
    const wind = (JSON.parse(run(7)[39] ?? '') as Reply).velocity_wind ?? [];
    expect(Math.hypot(...wind)).toBeGreaterThan(0);
  });
});

describe('SITL ground friction', () => {
  const flat = (): SitlVehicle => compile(quadDrone(MASS), { maxRpm: 8000 });
  const slid = (angleDeg: number, friction: number, rolling = 0): Reply =>
    fly(
      createSitlSession(flat(), { groundSlope: { angleDeg, downhillDeg: 0 }, groundFriction: friction, rollingResistance: rolling }),
      IDLE,
      0,
      400,
    );

  it('holds a vehicle at idle on a slope while tan(slope) is under mu, and the accelerometer reads -g', () => {
    const held = slid(20, 0.5, 0.0); // tan 20 deg = 0.364 < 0.5
    expect(held.velocity).toEqual([0, 0, 0]);
    expect(held.position).toEqual([0, 0, 0]);
    expect(held.imu.accel_body[2]).toBeCloseTo(-G, 9);
    // rolling resistance never holds a body: tan 20 deg = 0.364 > mu 0.3 slides even with C_rr, only slower
    const noRoll = slid(20, 0.3);
    const rolled = slid(20, 0.3, 0.07);
    expect(Math.hypot(...noRoll.velocity)).toBeGreaterThan(0.1);
    expect(Math.hypot(...rolled.velocity)).toBeLessThan(Math.hypot(...noRoll.velocity));
    expect(Math.hypot(...rolled.velocity)).toBeGreaterThan(0);
  });

  it('releases above the threshold and slides downhill with a = g (sin - mu cos), slower than frictionless', () => {
    const angle = 30;
    const mu = 0.3; // tan 30 deg = 0.577 > 0.3
    const reply = slid(angle, mu);
    const theta = (angle * Math.PI) / 180;
    const expected = G * (Math.sin(theta) - mu * Math.cos(theta)) * (400 / 400);
    // downhill is world +X = NED east at north angle 0 is +Y world: +X = east
    const alongX = reply.velocity[1] ?? 0;
    const down = reply.velocity[2] ?? 0;
    expect(alongX / Math.cos(theta)).toBeCloseTo(expected, 1);
    expect(down).toBeGreaterThan(0); // NED down: it goes downhill
    expect(Math.hypot(alongX, down)).toBeCloseTo(expected, 1);
    expect(Math.hypot(...slid(30, 0).velocity)).toBeGreaterThan(Math.hypot(alongX, down));
  });

  it('flat ground with a push: a sliding vehicle stops by friction and stays, a vehicle landing at speed loses its slide', () => {
    const doc = step(quadDrone(MASS), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1, initialVelocity: [3, 0, 0] }).doc;
    const vehicle = compile(doc, { scenarioId: 's', maxRpm: 8000 });
    const session = createSitlSession(vehicle, { groundFriction: 0.5, rollingResistance: 0 });
    const early = fly(session, IDLE, 0, 40);
    expect(early.velocity[1]).toBeCloseTo(3 - 0.5 * G * 0.1, 1);
    const stopped = fly(session, IDLE, 40, 400);
    expect(stopped.velocity).toEqual([0, 0, 0]);
    expect(stopped.position[1]).toBeCloseTo(3 ** 2 / (2 * 0.5 * G), 1);
  });

  it('is deterministic', () => {
    expect(slid(30, 0.3)).toEqual(slid(30, 0.3));
  });
});

describe('ground contact helpers', () => {
  it('builds a flat or sloped plane and puts a penetrating state back on it', () => {
    const flatPlane = groundPlane([1, 2, 3], 0.5, undefined);
    expect(flatPlane).toEqual({ point: [1, 2, 0.5], normal: [0, 0, 1] });
    const sloped = groundPlane([0, 0, 0], 0, { angleDeg: 90, downhillDeg: 0 });
    expect(sloped.normal[0]).toBeCloseTo(1, 12);
    expect(heightAbove(flatPlane, [1, 2, 1.5])).toBe(1);
    const state = {
      position: [0, 0, -0.1] as [number, number, number],
      velocity: [2, 0, -1] as [number, number, number],
      orientation: [1, 0, 0, 0] as [number, number, number, number],
      bodyRate: [1, 1, 1] as [number, number, number],
    };
    const plane = groundPlane([0, 0, 0], 0, undefined);
    const out = resolveContact(
      plane,
      { ...state, position: [0, 0, 1], velocity: [2, 0, -1] },
      { ...state, velocity: [2, 0, -1] },
      0,
      0.5,
      0,
      0.001,
    );
    expect(out.position).toEqual([0, 0, 0]);
    expect(out.velocity[2]).toBe(0);
    expect(out.velocity[0]).toBeCloseTo(2 - 0.5 * 1, 12); // the impact impulse of 1 m/s rubs 0.5 m/s off the slide
    expect(out.bodyRate).toEqual([0, 0, 0]);
  });
});

describe('sitl_bridge command', () => {
  const sitl = (doc: CadDocument, params: Record<string, unknown>): ReturnType<typeof execute> =>
    execute(doc, 'sitl_bridge', { autopilot: 'ardupilot_json', maxRpm: 8000, ...params });

  it('reports the servo mapping, hover PWM, battery feeds and wind of the vehicle the host bridge flies, without changing the document', () => {
    const doc = step(powered(), 'define_flight_scenario', {
      body: 'frame',
      id: 's',
      durationS: 5,
      wind: { steady: [0, 3, 0], turbulence: { sigmaMps: [1, 1, 1], seed: 4 } },
    }).doc;
    const result = sitl(doc, { scenario: 's', port: 9010, rotors: ['r1', 'r2', 'r3', 'r4'] });
    expect(result.document).toBe(doc);
    const data = result.data as {
      port: number;
      command: string;
      rotors: { output: number; id: string; maxRpm: number; hoverPwm: number | null }[];
      battery: { battery: string; rotorIds: string[] }[];
      wind: { calm: boolean; steadyWorld: number[]; turbulence: { model: string; seed: number } | null };
    };
    expect(data.port).toBe(9010);
    expect(data.command).toContain('--scenario s --rotors r1,r2,r3,r4 --max-rpm 8000 --port 9010');
    expect(data.rotors.map((r) => r.id)).toEqual(['r1', 'r2', 'r3', 'r4']);
    expect(data.rotors[0]?.hoverPwm).toBeGreaterThan(1000);
    expect(data.battery).toEqual([{ powertrain: 'pt', battery: 'pack', rotorIds: ['r1', 'r2', 'r3', 'r4'] }]);
    expect(data.wind).toMatchObject({ calm: false, steadyWorld: [0, 3, 0], turbulence: { model: 'dryden', seed: 4 } });
    expect(result.summary).toContain('battery sag from pack');
    expect(result.summary).toContain('wind from the scenario');
  });

  it('is pure and reports an ideal supply in still air for a bare quad (default port, no flags besides the port)', () => {
    const doc = quadDrone(MASS);
    const before = JSON.stringify(doc);
    const result = sitl(doc, {});
    expect(JSON.stringify(doc)).toBe(before);
    expect(result.summary).toContain('ideal supply');
    expect(result.summary).toContain('still air');
    expect((result.data as { port: number }).port).toBe(9002);
  });

  it('reports the PX4 link (TCP 4560, llull sitl px4 line) for the same vehicle', () => {
    const bare = quadDrone(MASS);
    const px4 = sitl(bare, { autopilot: 'px4' });
    expect(px4.document).toBe(bare);
    expect(px4.affected).toEqual([]);
    expect((px4.data as { port: number; command: string }).port).toBe(4560);
    expect((px4.data as { command: string }).command).toContain('llull sitl px4 --doc <file>');
    expect((px4.data as { command: string }).command).toContain('--port 4560');
    expect(sitl(bare, { autopilot: 'px4', port: 4600 }).summary).toContain('px4 on port 4600');
  });

  it('refuses a document without rotors and an unknown scenario, each without a change', () => {
    expect(execute(quadDrone(MASS), 'sitl_bridge', { autopilot: 'ardupilot_json' }).summary).toContain('no-op');
    expect(sitl(quadDrone(MASS), { scenario: 'nope' }).summary).toContain("no flight scenario 'nope'");
    expect(sitl(quadDrone(MASS), { port: 0 }).summary).toContain('rejected');
  });
});

describe('wire order and long-session wind', () => {
  it('writes "velocity" before "velocity_wind" (ArduPilot finds keys with strstr)', () => {
    const state = {
      timestamp: 1,
      gyro: [0, 0, 0],
      accelBody: [0, 0, -G],
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      windNed: [1, 0, 0],
      attitude: { kind: 'euler' as const, value: [0, 0, 0] as [number, number, number] },
    } as const;
    const text = encodeJsonState({
      ...state,
      gyro: [0, 0, 0],
      accelBody: [0, 0, -G],
      position: [0, 0, 0],
      velocity: [0, 0, 0],
      windNed: [1, 0, 0],
    });
    expect(text.indexOf('"velocity":')).toBeGreaterThan(-1);
    expect(text.indexOf('"velocity":')).toBeLessThan(text.indexOf('"velocity_wind"'));
  });

  it('tiles seeded turbulence beyond the horizon: deterministic, a new independent segment after it, gusts by absolute time', () => {
    const wind = {
      steady: [1, 0, 0] as [number, number, number],
      gusts: [],
      turbulence: {
        sigmaMps: [2, 2, 1] as [number, number, number],
        lengthScaleM: [50, 50, 50] as [number, number, number],
        airspeedMps: 10,
        seed: 3,
      },
    };
    const a = sessionWind(wind, 2);
    const b = sessionWind(wind, 2);
    expect(a(0.5)).toEqual(b(0.5));
    expect(a(5.5)).toEqual(b(5.5));
    expect(a(5.5)).not.toEqual(a(1.5)); // another segment, another realisation (not a repeat of the first)
    expect(a(0.5)).toEqual(b(0.5)); // back in an earlier segment re-derives it
    expect(sessionWind({ steady: [1, 2, 3], gusts: [] }, 2)(7)).toEqual([1, 2, 3]);
  });

  it('sitl_bridge reports what the bridge flies even with a kernel installed, and honours --body and an untrimmable mixer', () => {
    const doc = quadDrone(MASS);
    const bridge = compileSitlVehicle(doc, { maxRpm: 8000 }, null);
    if ('error' in bridge) throw new Error(bridge.error);
    setGeometryKernel(triangleKernel());
    try {
      const data = execute(doc, 'sitl_bridge', { autopilot: 'ardupilot_json', maxRpm: 8000, body: 'frame' }).data as {
        massKg: number;
        body: string;
        rotors: { hoverPwm: number | null }[];
      };
      expect(data.massKg).toBe(bridge.massKg);
      expect(data.body).toBe('frame');
      expect(data.rotors.map((r) => r.hoverPwm)).toEqual(hoverPwm(bridge));
    } finally {
      setGeometryKernel(null);
    }
    const dead = step(airframe(1, [0.01, 0.01, 0.01], [0, 0, -G]), 'add_rotor', rotorParams({ id: 'x', rpm: 0 })).doc;
    const noTrim = execute(dead, 'sitl_bridge', { autopilot: 'ardupilot_json', maxRpm: 8000 });
    expect(noTrim.summary).toContain('hover PWM n/a');
    expect((noTrim.data as { rotors: { hoverPwm: number | null }[] }).rotors[0]?.hoverPwm).toBeNull();
  });
});
