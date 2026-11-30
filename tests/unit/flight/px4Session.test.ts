/** PX4 lock-step session (13 FLT M6c): a fake PX4 sends HIL_ACTUATOR_CONTROLS, the vehicle answers HIL_SENSOR / HIL_GPS / HIL_STATE_QUATERNION. */
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createPx4Session, hoverPwm, type Px4Session, type Px4SessionOptions, type SitlVehicle } from '@dynamics/index';
import { createMavParser, decodePayload, encodeFrame, type MavValues } from '@dynamics/flight/sitl/px4/mavlink';
import { HEARTBEAT, HIL_ACTUATOR_CONTROLS, HIL_SENSOR_FIELDS_UPDATED, SIM_LINK_SPECS } from '@dynamics/flight/sitl/px4/mavlinkMessages';
import { isaPressureHpa } from '@dynamics/flight/sitl/px4/px4Sensors';
import { execute } from '@core/commands/registry';
import { quadDrone, step as scenarioStep } from './flightFixture';

function vehicle(): SitlVehicle {
  const compiled = compileSitlVehicle(quadDrone(), { maxRpm: 8000 }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
}

interface Received {
  readonly name: string;
  readonly values: MavValues;
}

/** The fake PX4: decodes what the simulator wrote. */
function decode(frames: readonly Uint8Array[]): Received[] {
  const parser = createMavParser(SIM_LINK_SPECS);
  const specs = new Map(SIM_LINK_SPECS.map((spec) => [spec.id, spec]));
  return frames
    .flatMap((frame) => parser.push(frame))
    .map((message) => {
      const spec = specs.get(message.id);
      if (spec === undefined) throw new Error(`unexpected message ${message.id}`);
      return { name: spec.name, values: decodePayload(spec, message.payload) };
    });
}

let sequence = 0;
const controls = (output: number, armed = true, count = 4): Uint8Array =>
  encodeFrame(
    HIL_ACTUATOR_CONTROLS,
    {
      time_usec: sequence * 4000,
      flags: 1,
      controls: Array.from({ length: 16 }, (_, i) => (i < count ? output : 0)),
      mode: armed ? 129 : 1,
    },
    { sequence: sequence++, systemId: 1, componentId: 1 },
  );

function run(session: Px4Session, steps: number, output: number, armed = true): Received[][] {
  const batches: Received[][] = [decode(session.start())];
  for (let i = 0; i < steps; i++) batches.push(decode(session.handleBytes(controls(output, armed)).frames));
  return batches;
}

const num = (values: MavValues, key: string): number => {
  const value = values[key];
  if (typeof value !== 'number') throw new Error(`${key} is not a scalar`);
  return value;
};
const pick = (batch: Received[] | undefined, name: string): MavValues => {
  const found = batch?.find((message) => message.name === name);
  if (found === undefined) throw new Error(`no ${name}`);
  return found.values;
};

function drifting(northAngleDeg: number, velocity: [number, number, number]): SitlVehicle {
  const site = { latitudeDeg: 48, longitudeDeg: 2, dateTime: '2026-06-21T12:00:00Z', northAngleDeg };
  const doc = scenarioStep(quadDrone(), 'define_flight_scenario', { body: 'frame', id: 's', durationS: 1, initialVelocity: velocity }).doc;
  const compiled = compileSitlVehicle(execute(doc, 'set_site_context', site).document, { maxRpm: 8000, scenarioId: 's' }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
}

describe('createPx4Session', () => {
  it('opens with a sensor batch at t = 0: specific force -g in FRD, ISA baro, magnetometer, GPS at home, level quaternion', () => {
    const [first] = run(createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } }), 0, 0);
    expect(first?.map((m) => m.name)).toEqual(['HIL_SENSOR', 'HIL_GPS', 'HIL_STATE_QUATERNION']);
    const sensor = pick(first, 'HIL_SENSOR');
    expect(num(sensor, 'time_usec')).toBe(4000); // time 0 is PX4's "unset" clock: start at one step
    expect(num(sensor, 'zacc')).toBeCloseTo(-9.80665, 4);
    expect(num(sensor, 'xacc')).toBeCloseTo(0, 6);
    expect(num(sensor, 'fields_updated')).toBe(HIL_SENSOR_FIELDS_UPDATED);
    expect(num(sensor, 'abs_pressure')).toBeCloseTo(isaPressureHpa(488), 3);
    expect(num(sensor, 'abs_pressure')).toBeGreaterThan(950);
    expect(num(sensor, 'pressure_alt')).toBeCloseTo(488, 6);
    const mag = Math.hypot(num(sensor, 'xmag'), num(sensor, 'ymag'), num(sensor, 'zmag'));
    expect(mag).toBeCloseTo(Math.hypot(0.2112, 0.0043, 0.4298), 5);
    const gps = pick(first, 'HIL_GPS');
    expect(num(gps, 'lat')).toBe(473977420);
    expect(num(gps, 'lon')).toBe(85455940);
    expect(num(gps, 'alt')).toBe(488000);
    expect(num(gps, 'fix_type')).toBe(3);
    const q = pick(first, 'HIL_STATE_QUATERNION')['attitude_quaternion'];
    expect(Math.hypot(...(q as number[]))).toBeCloseTo(1, 6);
  });

  it('answers each HIL_ACTUATOR_CONTROLS with one batch 4 ms later; GPS every 25th step; heartbeats are ignored', () => {
    const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } });
    const batches = run(session, 51, 0.5);
    expect(batches.map((b) => num(pick(b, 'HIL_SENSOR'), 'time_usec'))).toEqual(Array.from({ length: 52 }, (_, i) => (i + 1) * 4000));
    const withGps = batches.flatMap((b, i) => (b.some((m) => m.name === 'HIL_GPS') ? [i] : []));
    expect(withGps).toEqual([0, 25, 50]);
    expect(session.handleBytes(encodeFrame(HEARTBEAT, { type: 2 }, { sequence: 0, systemId: 1, componentId: 1 })).steps).toBe(0);
    expect(session.stats.heartbeats).toBe(1);
    expect(session.timeUsec()).toBe(52 * 4000);
  });

  it('hover output holds a free vehicle; full output climbs (altitude up, NED down velocity negative, GPS alt up)', () => {
    const hover = (hoverPwm(vehicle()) ?? [])[0] ?? 1000;
    const level = run(createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } }), 250, (hover - 1000) / 1000);
    const end = level[level.length - 1];
    expect(Math.abs(num(pick(end, 'HIL_STATE_QUATERNION'), 'vz'))).toBeLessThan(15);
    const up = run(createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } }), 250, 1);
    const top = up[up.length - 1];
    expect(num(pick(top, 'HIL_STATE_QUATERNION'), 'vz')).toBeLessThan(-100);
    expect(num(pick(top, 'HIL_STATE_QUATERNION'), 'alt')).toBeGreaterThan(488000 + 500);
    expect(num(pick(top, 'HIL_SENSOR'), 'pressure_alt')).toBeGreaterThan(488.5);
    expect(num(pick(top, 'HIL_SENSOR'), 'abs_pressure')).toBeLessThan(isaPressureHpa(488));
  });

  it('a disarmed PX4 (mode without the armed flag) leaves the vehicle on the ground whatever the outputs say', () => {
    const batches = run(createPx4Session(vehicle()), 250, 1, false);
    const end = batches[batches.length - 1];
    expect(num(pick(end, 'HIL_STATE_QUATERNION'), 'vz')).toBe(0);
    expect(num(pick(end, 'HIL_SENSOR'), 'zacc')).toBeCloseTo(-9.80665, 3);
  });

  it('ignores NaN and out-of-range outputs and extra channels (clamped to 0..1)', () => {
    const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } });
    session.start();
    const nan = encodeFrame(
      HIL_ACTUATOR_CONTROLS,
      { time_usec: 0, controls: [Number.NaN, 9, -3, 0.5, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1], mode: 129 },
      { sequence: 0, systemId: 1, componentId: 1 },
    );
    const reply = decode(session.handleBytes(nan).frames);
    expect(Number.isFinite(num(pick(reply, 'HIL_SENSOR'), 'zacc'))).toBe(true);
  });

  it('is deterministic: two runs give identical bytes; noise is seeded, off by default and only on HIL_SENSOR', () => {
    const bytes = (options: Px4SessionOptions): string => {
      sequence = 0;
      const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null }, ...options });
      const out = [...session.start()];
      for (let i = 0; i < 30; i++) out.push(...session.handleBytes(controls(0.6)).frames);
      return out.map((frame) => Buffer.from(frame).toString('hex')).join('');
    };
    const noise = { seed: 5, accelMps2: 0.05, gyroRadps: 0.01, magGauss: 0.01, baroHpa: 0.1 };
    expect(bytes({})).toBe(bytes({}));
    expect(bytes({ noise })).toBe(bytes({ noise }));
    expect(bytes({ noise })).not.toBe(bytes({}));
    expect(bytes({ noise })).not.toBe(bytes({ noise: { ...noise, seed: 6 } }));
    const quiet = run(createPx4Session(vehicle()), 3, 0);
    const noisy = run(createPx4Session(vehicle(), { noise }), 3, 0);
    expect(num(pick(noisy[2], 'HIL_SENSOR'), 'xacc')).not.toBe(num(pick(quiet[2], 'HIL_SENSOR'), 'xacc'));
    expect(pick(noisy[2], 'HIL_STATE_QUATERNION')['xacc']).toBe(pick(quiet[2], 'HIL_STATE_QUATERNION')['xacc']);
  });

  it('start() restarts the vehicle (a new PX4 connection)', () => {
    const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } });
    run(session, 100, 1);
    const [again] = [decode(session.start())];
    expect(num(pick(again, 'HIL_SENSOR'), 'time_usec')).toBe(4000);
    expect(num(pick(again, 'HIL_STATE_QUATERNION'), 'alt')).toBe(488000);
  });

  it('honours the home point and the step length', () => {
    const session = createPx4Session(vehicle(), { stepUs: 2000, home: { latDeg: 10, lonDeg: -20, altM: 5 } });
    const batches = run(session, 2, 0);
    expect(num(pick(batches[0], 'HIL_GPS'), 'lat')).toBe(100000000);
    expect(num(pick(batches[0], 'HIL_GPS'), 'lon')).toBe(-200000000);
    expect(num(pick(batches[2], 'HIL_SENSOR'), 'time_usec')).toBe(6000);
  });

  it('reports a northward drift at a rotated site: latitude rises, vn > 0, course 0, heading and body mag follow the rotated north', () => {
    // site north = world -X (north angle 90): a body moving along world -X goes north; modelled along +X it faces south
    const session = createPx4Session(drifting(90, [-2, 0, 0]), { vehicle: { groundAltitudeM: null }, gpsPeriodS: 0.004 });
    const batches = run(session, 50, 0);
    const first = batches[0];
    const last = batches[batches.length - 1];
    expect(num(pick(last, 'HIL_GPS'), 'lat')).toBeGreaterThan(num(pick(first, 'HIL_GPS'), 'lat'));
    expect(num(pick(last, 'HIL_GPS'), 'lon')).toBe(num(pick(first, 'HIL_GPS'), 'lon'));
    expect(num(pick(first, 'HIL_GPS'), 'vn')).toBeCloseTo(200, 0);
    expect(num(pick(first, 'HIL_GPS'), 've')).toBeCloseTo(0, 0);
    expect(num(pick(first, 'HIL_GPS'), 'vel')).toBeCloseTo(200, 0);
    expect(num(pick(first, 'HIL_GPS'), 'cog')).toBe(0);
    const [w, x, y, z] = pick(first, 'HIL_STATE_QUATERNION')['attitude_quaternion'] as number[];
    const yaw = Math.atan2(2 * ((w ?? 0) * (z ?? 0) + (x ?? 0) * (y ?? 0)), 1 - 2 * ((y ?? 0) ** 2 + (z ?? 0) ** 2));
    expect(Math.abs(yaw)).toBeCloseTo(Math.PI, 3);
    const sensor = pick(first, 'HIL_SENSOR');
    // facing south: body x = -north field, body y = -east field
    expect(num(sensor, 'xmag')).toBeCloseTo(-0.2112, 4);
    expect(num(sensor, 'ymag')).toBeCloseTo(-0.0043, 4);
  });

  it('marks the course unknown (65535) below 0.05 m/s', () => {
    const batches = run(createPx4Session(vehicle()), 1, 0);
    expect(num(pick(batches[0], 'HIL_GPS'), 'cog')).toBe(65535);
  });

  it("start() drops half a frame left by a dropped connection: the next connection's first controls count", () => {
    const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } });
    session.start();
    const half = controls(1, true);
    expect(session.handleBytes(half.subarray(0, 20)).steps).toBe(0);
    session.start();
    expect(session.handleBytes(controls(2)).steps).toBe(1);
  });

  it('freeRun() steps with the motors stopped and answers one batch, time advancing one step each call', () => {
    const session = createPx4Session(vehicle(), { vehicle: { groundAltitudeM: null } });
    session.start();
    const times = [0, 1, 2].map(() => num(pick(decode(session.freeRun()), 'HIL_SENSOR'), 'time_usec'));
    expect(times).toEqual([8000, 12000, 16000]);
    expect(num(pick(decode(session.freeRun()), 'HIL_STATE_QUATERNION'), 'vz')).toBeGreaterThan(0); // falling, no thrust
  });
});
