/**
 * Lock-step PX4 SITL session (simulator side of PX4's `simulator_mavlink`, MAVLink over TCP): PX4 sends HIL_ACTUATOR_CONTROLS once per
 * step, the vehicle advances by one step (default 4 ms = 250 Hz, the rate of PX4's Gazebo bridge) and answers HIL_SENSOR (+ HIL_GPS at its own
 * rate, + the ground truth HIL_STATE_QUATERNION). The first batch is sent on connect: PX4 waits for a sensor time before its first output.
 * Motor outputs are 0..1 (disarmed or not armed = 0) and map linearly onto rotor rpm, the same law as ArduPilot's PWM 1000..2000; a tilt servo control
 * (-1..1 or 0..1) maps linearly onto its angle limits. Socket-free,
 * deterministic.
 */

import type { Vec3 } from '@core/model/vectors';
import { appendAll } from '@lib/appendAll';
import { maxOf } from '@lib/arrayExtrema';
import { createMavParser, decodePayload, encodeFrame, type MavParserStats, type MavSpec, type MavValues } from './mavlink';
import {
  HEARTBEAT,
  HIL_ACTUATOR_CONTROLS,
  HIL_GPS,
  HIL_SENSOR,
  HIL_STATE_QUATERNION,
  MAV_MODE_FLAG_ARMED,
  PX4_LINK_SPECS,
} from './mavlinkMessages';
import {
  DEFAULT_HOME,
  DEFAULT_MAG_NED_GAUSS,
  hilGps,
  hilSensor,
  hilStateQuaternion,
  type HomePosition,
  type SensorNoise,
} from './px4Sensors';
import { pwmOfTiltControl } from '../../rotorTilt';
import { createSitlSession, type SitlSessionOptions } from '../sitlSession';
import type { SitlVehicle } from '../sitlVehicle';

export interface Px4SessionOptions {
  /** Ground, friction, motor lag, ...: the SITL session options (the attitude is always sent as the HIL quaternion). */
  readonly vehicle?: Omit<SitlSessionOptions, 'attitude'>;
  /** µs per lock-step: one HIL_SENSOR per HIL_ACTUATOR_CONTROLS. Default 4000. */
  readonly stepUs?: number;
  /** s between HIL_GPS messages (rounded to whole steps, at least one). Default 0.1. */
  readonly gpsPeriodS?: number;
  readonly home?: HomePosition;
  /** Earth magnetic field, NED gauss. */
  readonly magNedGauss?: Vec3;
  /** Seeded sensor noise; absent = ideal sensors. */
  readonly noise?: SensorNoise;
}

export interface Px4Session {
  /** Restart the vehicle for a new connection (fresh stream parser and sequence, clock at one step) and return the first sensor batch. */
  start(): Uint8Array[];
  /** One step with every motor stopped, answered by one batch: the sensors a real PX4 needs to boot before its first controls (the host calls it on a timer until then). */
  freeRun(): Uint8Array[];
  /** Bytes read from the socket: the frames to write back, one batch per HIL_ACTUATOR_CONTROLS (at most `maxSteps` of them: later controls in the chunk are dropped). */
  handleBytes(chunk: Uint8Array, maxSteps?: number): { readonly frames: Uint8Array[]; readonly steps: number };
  /** Counts of the current connection's stream. */
  readonly stats: MavParserStats & { heartbeats: number };
  /** Simulation time of the last batch, µs. */
  timeUsec(): number;
  /** Tilt servo angle of every rotor now, deg (0 for a fixed rotor), in rotor order. */
  tiltDeg(): readonly number[];
  /** Free the engine session of the `engine` integrator (the host calls it when the link ends). */
  dispose(): void;
}

export const DEFAULT_PX4_STEP_US = 4000;
/** MAVLink ids of the simulator in the frames it sends. */
const SIM_SYSTEM_ID = 1;
const SIM_COMPONENT_ID = 1;
const DEFAULT_GPS_PERIOD_S = 0.1;
/** PWM scale of the shared motor law: output 0..1 = PWM 1000..2000. */
const PWM_MIN = 1000;
const PWM_RANGE = 1000;

export function createPx4Session(vehicle: SitlVehicle, options: Px4SessionOptions = {}): Px4Session {
  const stepUs = options.stepUs ?? DEFAULT_PX4_STEP_US;
  const stepS = stepUs / 1e6;
  const gpsEvery = Math.max(1, Math.round((options.gpsPeriodS ?? DEFAULT_GPS_PERIOD_S) / stepS));
  const sensors = {
    home: options.home ?? DEFAULT_HOME,
    magNedGauss: options.magNedGauss ?? DEFAULT_MAG_NED_GAUSS,
    ...(options.noise === undefined ? {} : { noise: options.noise }),
  };
  const session = createSitlSession(vehicle, { ...options.vehicle, attitude: 'quaternion' });
  let parser = createMavParser(PX4_LINK_SPECS);
  let heartbeats = 0;
  /** Lock-step counter: time is step * stepUs and starts at one step (time 0 is "unset" for PX4's lock-step scheduler). */
  let step = 1;
  let sequence = 0;

  const frame = (spec: MavSpec, values: MavValues): Uint8Array =>
    encodeFrame(spec, values, { sequence: sequence++, systemId: SIM_SYSTEM_ID, componentId: SIM_COMPONENT_ID });

  function batch(): Uint8Array[] {
    const state = session.snapshot();
    const timeUsec = step * stepUs;
    return [
      frame(HIL_SENSOR, hilSensor(state, timeUsec, step, sensors)),
      ...((step - 1) % gpsEvery === 0 ? [frame(HIL_GPS, hilGps(state, timeUsec, sensors))] : []),
      frame(HIL_STATE_QUATERNION, hilStateQuaternion(state, timeUsec, sensors)),
    ];
  }

  /** Servo channels of the tilting rotors (1-based output n = control n - 1). */
  const tiltChannels = vehicle.rotors.flatMap((rotor) => {
    const { tilt } = rotor.rotor;
    return tilt === undefined || tilt.channel === undefined ? [] : [{ tilt, channel: tilt.channel }];
  });
  const outputs = maxOf([vehicle.rotors.length, ...tiltChannels.map(({ channel }) => channel)]);

  /** Motor outputs 0..1 of the message as servo PWM per rotor (not armed = stopped), then the tilt servo controls as PWM on their channels (no signal elsewhere). */
  function pwmOf(values: MavValues): number[] {
    const armed = (Number(values['mode']) & MAV_MODE_FLAG_ARMED) !== 0;
    const raw = values['controls'];
    const controls = raw === undefined || typeof raw === 'number' ? [] : raw;
    const pwm = Array.from({ length: outputs }, (_, i) => {
      if (i >= vehicle.rotors.length) return 0;
      const output = controls[i] ?? 0;
      return PWM_MIN + (armed && Number.isFinite(output) ? PWM_RANGE * Math.min(1, Math.max(0, output)) : 0);
    });
    for (const { tilt, channel } of tiltChannels) pwm[channel - 1] = pwmOfTiltControl(tilt, controls[channel - 1] ?? Number.NaN);
    return pwm;
  }

  const stopped = (): number[] => vehicle.rotors.map(() => PWM_MIN);

  return {
    get stats() {
      return { ...parser.stats, heartbeats };
    },
    start() {
      session.restart();
      parser = createMavParser(PX4_LINK_SPECS);
      heartbeats = 0;
      sequence = 0;
      step = 1;
      return batch();
    },
    freeRun() {
      session.advance(stepS, stopped());
      step++;
      return batch();
    },
    handleBytes(chunk, maxSteps = Infinity) {
      const frames: Uint8Array[] = [];
      let steps = 0;
      for (const message of parser.push(chunk)) {
        if (message.id === HEARTBEAT.id) heartbeats++;
        if (message.id !== HIL_ACTUATOR_CONTROLS.id || steps >= maxSteps) continue;
        session.advance(stepS, pwmOf(decodePayload(HIL_ACTUATOR_CONTROLS, message.payload)));
        step++;
        steps++;
        appendAll(frames, batch());
      }
      return { frames, steps };
    },
    timeUsec: () => step * stepUs,
    tiltDeg: session.tiltDeg,
    dispose: session.dispose,
  };
}
