/**
 * The MAVLink messages of PX4's simulator link (common.xml, minimal.xml of github.com/mavlink/mavlink, fetched 2026-11-30): field tables in wire order
 * (size-sorted, stable; extensions last) with the CRC_EXTRA derived from the definitions (pinned and re-derived in tests/unit/flight/px4Mavlink.test.ts).
 * PX4 -> simulator: HEARTBEAT, HIL_ACTUATOR_CONTROLS. Simulator -> PX4: HIL_SENSOR, HIL_GPS, HIL_STATE_QUATERNION.
 */

import type { MavField, MavSpec } from './mavlink';

const f32 = (name: string, count?: number): MavField => ({ name, type: 'f32', ...(count === undefined ? {} : { count }) });
const i32 = (name: string): MavField => ({ name, type: 'i32' });
const i16 = (name: string): MavField => ({ name, type: 'i16' });
const u16 = (name: string): MavField => ({ name, type: 'u16' });
const u8 = (name: string): MavField => ({ name, type: 'u8' });

export const HEARTBEAT: MavSpec = {
  id: 0,
  name: 'HEARTBEAT',
  crcExtra: 50,
  fields: [{ name: 'custom_mode', type: 'u32' }, u8('type'), u8('autopilot'), u8('base_mode'), u8('system_status'), u8('mavlink_version')],
};

export const HIL_ACTUATOR_CONTROLS: MavSpec = {
  id: 93,
  name: 'HIL_ACTUATOR_CONTROLS',
  crcExtra: 47,
  fields: [{ name: 'time_usec', type: 'u64' }, { name: 'flags', type: 'u64' }, f32('controls', 16), u8('mode')],
};

export const HIL_SENSOR: MavSpec = {
  id: 107,
  name: 'HIL_SENSOR',
  crcExtra: 108,
  fields: [
    { name: 'time_usec', type: 'u64' },
    ...[
      'xacc',
      'yacc',
      'zacc',
      'xgyro',
      'ygyro',
      'zgyro',
      'xmag',
      'ymag',
      'zmag',
      'abs_pressure',
      'diff_pressure',
      'pressure_alt',
      'temperature',
    ].map((n) => f32(n)),
    { name: 'fields_updated', type: 'u32' },
    { ...u8('id'), extension: true },
  ],
};

export const HIL_GPS: MavSpec = {
  id: 113,
  name: 'HIL_GPS',
  crcExtra: 124,
  fields: [
    { name: 'time_usec', type: 'u64' },
    i32('lat'),
    i32('lon'),
    i32('alt'),
    u16('eph'),
    u16('epv'),
    u16('vel'),
    i16('vn'),
    i16('ve'),
    i16('vd'),
    u16('cog'),
    u8('fix_type'),
    u8('satellites_visible'),
    { ...u8('id'), extension: true },
    { ...u16('yaw'), extension: true },
  ],
};

export const HIL_STATE_QUATERNION: MavSpec = {
  id: 115,
  name: 'HIL_STATE_QUATERNION',
  crcExtra: 4,
  fields: [
    { name: 'time_usec', type: 'u64' },
    f32('attitude_quaternion', 4),
    f32('rollspeed'),
    f32('pitchspeed'),
    f32('yawspeed'),
    i32('lat'),
    i32('lon'),
    i32('alt'),
    i16('vx'),
    i16('vy'),
    i16('vz'),
    u16('ind_airspeed'),
    u16('true_airspeed'),
    i16('xacc'),
    i16('yacc'),
    i16('zacc'),
  ],
};

/** `fields_updated` of HIL_SENSOR (HIL_SENSOR_UPDATED_FLAGS): accel, gyro, mag, abs_pressure, pressure_alt, temperature; no differential pressure (a copter has no pitot). */
export const HIL_SENSOR_FIELDS_UPDATED = 0b1_1011_1111_1111;

/** MAV_MODE_FLAG_SAFETY_ARMED of HIL_ACTUATOR_CONTROLS.mode. */
export const MAV_MODE_FLAG_ARMED = 128;

export const PX4_LINK_SPECS: readonly MavSpec[] = [HEARTBEAT, HIL_ACTUATOR_CONTROLS];
export const SIM_LINK_SPECS: readonly MavSpec[] = [HIL_SENSOR, HIL_GPS, HIL_STATE_QUATERNION];
