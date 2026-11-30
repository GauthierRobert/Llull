/**
 * ArduPilot JSON SITL wire format (libraries/SITL/examples/JSON/readme.md): the servo packet ArduPilot sends over UDP and the JSON state it
 * expects back each frame. Pure byte / string translation; no sockets (those are the server's).
 */

import type { Quaternion, Vec3 } from '@core/model/vectors';

const MAGIC_16 = 18458;
const MAGIC_32 = 29569;
const HEADER_BYTES = 8;

/** One servo packet: ArduPilot's frame rate (Hz), its frame counter and the PWM outputs in microseconds. */
export interface ServoFrame {
  readonly frameRate: number;
  readonly frameCount: number;
  readonly pwm: readonly number[];
}

/** Parse a servo packet (little endian: u16 magic, u16 frame rate, u32 frame count, 16 or 32 u16 PWM), or why it is not one. */
export function parseServoPacket(packet: Uint8Array): ServoFrame | { readonly error: string } {
  if (packet.byteLength < HEADER_BYTES) return { error: `packet of ${packet.byteLength} bytes is shorter than the 8-byte header` };
  const view = new DataView(packet.buffer, packet.byteOffset, packet.byteLength);
  const magic = view.getUint16(0, true);
  const channels = magic === MAGIC_16 ? 16 : magic === MAGIC_32 ? 32 : 0;
  if (channels === 0) return { error: `unknown magic ${magic} (expected ${MAGIC_16} for 16 channels or ${MAGIC_32} for 32)` };
  const expected = HEADER_BYTES + 2 * channels;
  if (packet.byteLength !== expected) return { error: `magic ${magic} needs ${expected} bytes, got ${packet.byteLength}` };
  const frameRate = view.getUint16(2, true);
  if (frameRate === 0) return { error: 'frame rate 0' };
  const pwm = Array.from({ length: channels }, (_, i) => view.getUint16(HEADER_BYTES + 2 * i, true));
  return { frameRate, frameCount: view.getUint32(4, true), pwm };
}

/** Encode a servo packet (the fake ArduPilot of the tests); 16 channels unless `pwm` has more than 16 entries. */
export function encodeServoPacket(frame: ServoFrame): Uint8Array {
  const channels = frame.pwm.length > 16 ? 32 : 16;
  const bytes = new Uint8Array(HEADER_BYTES + 2 * channels);
  const view = new DataView(bytes.buffer);
  view.setUint16(0, channels === 16 ? MAGIC_16 : MAGIC_32, true);
  view.setUint16(2, frame.frameRate, true);
  view.setUint32(4, frame.frameCount, true);
  for (let i = 0; i < channels; i++) view.setUint16(HEADER_BYTES + 2 * i, frame.pwm[i] ?? 0, true);
  return bytes;
}

/** The state ArduPilot reads back, in its own (NED / FRD) conventions. */
export interface JsonState {
  /** s: simulation time, strictly increasing between frames. */
  readonly timestamp: number;
  /** rad/s, body FRD. */
  readonly gyro: Vec3;
  /** m/s², body FRD specific force (-g on z at rest). */
  readonly accelBody: Vec3;
  /** m, NED from home. */
  readonly position: Vec3;
  /** m/s, NED. */
  readonly velocity: Vec3;
  /** Battery terminal voltage (V) and current (A), when the document has a powertrain. */
  readonly battery?: { readonly voltageV: number; readonly currentA: number };
  /** m/s NED: velocity of the air, when there is wind (the JSON backend's `velocity_wind`). */
  readonly windNed?: Vec3;
  readonly attitude: { readonly kind: 'euler'; readonly value: Vec3 } | { readonly kind: 'quaternion'; readonly value: Quaternion };
}

/** The reply datagram: the JSON object framed by newlines, as ArduPilot's parser expects. */
export function encodeJsonState(state: JsonState): string {
  const body: Record<string, unknown> = {
    timestamp: state.timestamp,
    imu: { gyro: state.gyro, accel_body: state.accelBody },
    position: state.position,
    velocity: state.velocity,
    ...(state.battery === undefined ? {} : { battery: { voltage: state.battery.voltageV, current: state.battery.currentA } }),
    ...(state.windNed === undefined ? {} : { velocity_wind: state.windNed }),
    ...(state.attitude.kind === 'euler' ? { attitude: state.attitude.value } : { quaternion: state.attitude.value }),
  };
  return `\n${JSON.stringify(body)}\n`;
}
