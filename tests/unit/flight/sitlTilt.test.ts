/** 13 FLT-M6 tilt servos in SITL: an ArduPilot servo channel (PWM) and a PX4 actuator control move the rotor tilt; no channel = a fixed rotor, bit for bit. */
import { describe, expect, it } from 'vitest';
import { compileSitlVehicle, createPx4Session, createSitlSession, type SitlVehicle } from '@dynamics/index';
import { encodeServoPacket } from '@dynamics/flight/sitl/ardupilotWire';
import { encodeFrame } from '@dynamics/flight/sitl/px4/mavlink';
import { HIL_ACTUATOR_CONTROLS } from '@dynamics/flight/sitl/px4/mavlinkMessages';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { expectNoOp } from '../../helpers/expectNoOp';
import { quadDrone, step } from './flightFixture';

/** The reference quad with a tilt servo on r1 (about +y, ±40°) on `tilt`'s channel. */
function tiltQuad(tilt: Record<string, unknown> | null): CadDocument {
  return tilt === null
    ? quadDrone()
    : step(quadDrone(), 'set_rotor_tilt', { rotor: 'r1', axis: [0, 1, 0], minDeg: -40, maxDeg: 40, ...tilt }).doc;
}

function vehicleOf(doc: CadDocument): SitlVehicle {
  const compiled = compileSitlVehicle(doc, { maxRpm: 8000 }, null);
  if ('error' in compiled) throw new Error(compiled.error);
  return compiled;
}

const MOTORS = [1500, 1500, 1500, 1500];
const packet = (frameCount: number, pwm: number[]): Uint8Array => encodeServoPacket({ frameRate: 400, frameCount, pwm });

function fly(doc: CadDocument, pwm: (frame: number) => number[], frames: number): { replies: string[]; tilts: (readonly number[])[] } {
  const session = createSitlSession(vehicleOf(doc), { groundAltitudeM: null });
  const replies: string[] = [];
  const tilts: (readonly number[])[] = [];
  for (let frame = 0; frame < frames; frame++) {
    const result = session.handlePacket(packet(frame, pwm(frame)));
    if ('error' in result) throw new Error(result.error);
    replies.push(result.reply);
    tilts.push(session.tiltDeg());
  }
  return { replies, tilts };
}

describe('ArduPilot JSON tilt servo', () => {
  it('moves r1 from the PWM of its channel: 1500 µs = mid, 2000 µs = +40° at the rate limit', () => {
    const doc = tiltQuad({ channel: 5, rateDegS: 40 });
    const out = fly(doc, (frame) => [...MOTORS, frame < 40 ? 1500 : 2000], 400);
    expect(out.tilts[39]).toEqual([0, 0, 0, 0]);
    // 400 Hz frames: command 2000 from frame 40; 40 deg/s slews 0 -> 40° in 1 s = 400 frames, a sixth after 66.7 frames
    expect(out.tilts[40 + 99]?.[0]).toBeCloseTo(10, 6);
    expect(out.tilts[399]?.[0]).toBeCloseTo((40 * 360) / 400, 6);
    expect(out.tilts[399]?.slice(1)).toEqual([0, 0, 0]);
  });

  it('first-order lag: 63.2 % of the step after one time constant', () => {
    const doc = tiltQuad({ channel: 5, timeConstantS: 0.1 });
    const out = fly(doc, (frame) => [...MOTORS, frame === 0 ? 1500 : 2000], 80);
    // the command steps at frame 1 (t = 1/400 s): one tau = 40 frames later
    expect((out.tilts[40]?.[0] ?? 0) / 40).toBeCloseTo(1 - Math.exp(-1), 3);
  });

  it('tilting a rotor sideways changes the flight: the vehicle drifts and rolls differently from the fixed rotor', () => {
    const fixed = fly(tiltQuad(null), () => [...MOTORS, 1500], 200);
    const tilted = fly(tiltQuad({ channel: 5 }), () => [...MOTORS, 2000], 200);
    expect(tilted.replies.at(-1)).not.toBe(fixed.replies.at(-1));
    expect(tilted.tilts.at(-1)?.[0]).toBe(40);
  });

  it('a channel with no signal (PWM 0) holds the initial angle; the first command sets the angle without slewing', () => {
    const doc = tiltQuad({ channel: 5, rateDegS: 1, initialDeg: 10 });
    expect(fly(doc, () => [...MOTORS], 20).tilts.at(-1)?.[0]).toBe(10);
    expect(fly(doc, () => [...MOTORS, 1750], 3).tilts[0]?.[0]).toBeCloseTo(20, 6);
  });

  it('default off: no tilt, a tilt without channel at 0 and a channel left at its initial angle all fly bit-identically to the fixed rotors', () => {
    const base = fly(tiltQuad(null), () => [...MOTORS, 1700], 200).replies;
    expect(fly(tiltQuad({}), () => [...MOTORS, 1700], 200).replies).toEqual(base);
    expect(fly(tiltQuad({ timeConstantS: 0.1, rateDegS: 5 }), () => [...MOTORS, 1700], 200).replies).toEqual(base);
    expect(fly(tiltQuad({ channel: 5 }), () => [...MOTORS, 1500], 200).replies).toEqual(base);
  });

  it('restart returns the servo to its initial angle', () => {
    const session = createSitlSession(vehicleOf(tiltQuad({ channel: 5, initialDeg: 5 })), { groundAltitudeM: null });
    session.handlePacket(packet(0, [...MOTORS, 2000]));
    expect(session.tiltDeg()[0]).toBe(40);
    session.restart();
    expect(session.tiltDeg()).toEqual([5, 0, 0, 0]);
  });

  it('refuses a tilt channel that is a motor output', () => {
    const compiled = compileSitlVehicle(tiltQuad({ channel: 3 }), { maxRpm: 8000 }, null);
    expect(compiled).toHaveProperty('error');
    expect((compiled as { error: string }).error).toContain('motor outputs');
  });

  it('sitl_bridge lists the tilt servos and the motor-output clash is a no-op with the reason', () => {
    const doc = tiltQuad({ channel: 6 });
    const result = execute(doc, 'sitl_bridge', { autopilot: 'ardupilot_json', maxRpm: 8000 });
    expect((result.data as { tilts: unknown[] }).tilts).toEqual([{ rotor: 'r1', channel: 6, minDeg: -40, maxDeg: 40, initialDeg: 0 }]);
    expect(result.summary).toContain('r1=output 6');
    const held = execute(tiltQuad({}), 'sitl_bridge', { autopilot: 'px4', maxRpm: 8000 });
    expect(held.summary).toContain('r1=held');
    const clash = tiltQuad({ channel: 2 });
    expectNoOp(execute(clash, 'sitl_bridge', { autopilot: 'px4', maxRpm: 8000 }), clash, 'motor outputs');
  });
});

let sequence = 0;
const controls = (values: Record<number, number>, motors = 0.5): Uint8Array =>
  encodeFrame(
    HIL_ACTUATOR_CONTROLS,
    { time_usec: sequence * 4000, flags: 1, controls: Array.from({ length: 16 }, (_, i) => values[i] ?? (i < 4 ? motors : 0)), mode: 129 },
    { sequence: sequence++, systemId: 1, componentId: 1 },
  );

describe('first command after silence sets the angle without slewing', () => {
  it('ArduPilot: N frames at PWM 0, then 1750 µs: θ = 20° at once', () => {
    const session = createSitlSession(vehicleOf(tiltQuad({ channel: 5, rateDegS: 1 })), { groundAltitudeM: null });
    for (let frame = 0; frame < 10; frame++) session.handlePacket(packet(frame, [...MOTORS]));
    expect(session.tiltDeg()[0]).toBe(0);
    session.handlePacket(packet(10, [...MOTORS, 1750]));
    expect(session.tiltDeg()[0]).toBeCloseTo(20, 9);
  });

  it('PX4: freeRun() steps, then controls: θ = the command at once', () => {
    const session = createPx4Session(vehicleOf(tiltQuad({ channel: 5, rateDegS: 1 })), { vehicle: { groundAltitudeM: null } });
    session.start();
    for (let i = 0; i < 10; i++) session.freeRun();
    expect(session.tiltDeg()[0]).toBe(0);
    session.handleBytes(controls({ 4: 0.5 }));
    expect(session.tiltDeg()[0]).toBeCloseTo(20, 9);
  });
});

describe('PX4 lock-step tilt servo', () => {
  function tiltsAfter(doc: CadDocument, values: Record<number, number>, steps: number): number {
    const session = createPx4Session(vehicleOf(doc), { vehicle: { groundAltitudeM: null } });
    session.start();
    for (let i = 0; i < steps; i++) session.handleBytes(controls(values));
    return session.tiltDeg()[0] ?? Number.NaN;
  }

  it('control index channel - 1 (bipolar -1..1) drives the angle: +1 = maxDeg, -1 = minDeg, 0 = mid', () => {
    const doc = tiltQuad({ channel: 5 });
    expect(tiltsAfter(doc, { 4: 1 }, 5)).toBe(40);
    expect(tiltsAfter(doc, { 4: -1 }, 5)).toBe(-40);
    expect(tiltsAfter(doc, { 4: 0 }, 5)).toBe(0);
  });

  it('the PX4 bridge moves the vehicle differently with the servo commanded: unipolar 0..1 and bipolar agree on the same angle', () => {
    const run = (tilt: Record<string, unknown>, control: number): string => {
      const session = createPx4Session(vehicleOf(tiltQuad(tilt)), { vehicle: { groundAltitudeM: null } });
      session.start();
      let last = '';
      for (let i = 0; i < 100; i++) last = Buffer.from(session.handleBytes(controls({ 4: control })).frames.at(-1) ?? []).toString('hex');
      return last;
    };
    const bipolar = run({ channel: 5, rateDegS: 200 }, 0.5);
    expect(run({ channel: 5, rateDegS: 200, controlRange: 'unipolar' }, 0.75)).toBe(bipolar);
    expect(run({ channel: 5, rateDegS: 200 }, -0.5)).not.toBe(bipolar);
    expect(run({}, 0.5)).toBe(run({}, -0.5));
    expect(run({ channel: 5 }, 0.5)).not.toBe(run({}, 0.5));
  });

  it('a NaN tilt control is no signal (holds the angle); a fixed rotor ignores the control', () => {
    expect(tiltsAfter(tiltQuad({ channel: 5 }), { 4: Number.NaN }, 3)).toBe(0);
    expect(tiltsAfter(tiltQuad({}), { 4: 1 }, 3)).toBe(0);
  });
});
