/**
 * Sensor messages of the PX4 simulator link from one SITL state (NED / FRD, SI): HIL_SENSOR (IMU, magnetometer, barometer), HIL_GPS and the
 * ground truth HIL_STATE_QUATERNION. Position goes to latitude / longitude on a spherical earth around the home point (PX4's own geo model).
 * Noise is off unless asked: seeded (Philox stream per channel, draw index = step), so a run repeats exactly.
 */

import type { Vec3 } from '@core/model/vectors';
import { pow } from '@lib/pow';
import { rotateInverse } from '../../frames';
import { gaussian } from '../../noise';
import type { JsonState } from '../ardupilotWire';
import { HIL_SENSOR_FIELDS_UPDATED } from './mavlinkMessages';
import type { MavValues } from './mavlink';

/** m/s²: standard gravity (PX4 CONSTANTS_ONE_G). */
const STANDARD_GRAVITY = 9.80665;
/** m: mean earth radius of PX4's flat-earth conversions (CONSTANTS_RADIUS_OF_EARTH). */
const EARTH_RADIUS_M = 6371000;
/** hPa: ISA sea-level pressure. */
const SEA_LEVEL_HPA = 1013.25;

export interface HomePosition {
  readonly latDeg: number;
  readonly lonDeg: number;
  /** m above mean sea level at the start pose. */
  readonly altM: number;
}

/** PX4's default SITL home (Zurich). */
export const DEFAULT_HOME: HomePosition = { latDeg: 47.397742, lonDeg: 8.545594, altM: 488 };

/** Earth field in NED, gauss (Zurich, WMM order of magnitude). */
export const DEFAULT_MAG_NED_GAUSS: Vec3 = [0.2112, 0.0043, 0.4298];

export interface SensorNoise {
  readonly seed: number;
  /** 1 sigma per channel: accelerometer m/s², gyroscope rad/s, magnetometer gauss, barometer hPa. */
  readonly accelMps2: number;
  readonly gyroRadps: number;
  readonly magGauss: number;
  readonly baroHpa: number;
}

const NO_NOISE: SensorNoise = { seed: 0, accelMps2: 0, gyroRadps: 0, magGauss: 0, baroHpa: 0 };

export interface SensorOptions {
  readonly home: HomePosition;
  readonly magNedGauss: Vec3;
  readonly noise?: SensorNoise;
}

/** HIL_GPS.cog invalid marker (UINT16_MAX). */
const UNKNOWN_COURSE = 65535;

const clampInt = (value: number, min: number, max: number): number =>
  Math.round(Math.max(min, Math.min(max, Number.isFinite(value) ? value : 0)));
const clamp16 = (value: number): number => clampInt(value, -32768, 32767);

/** Geodetic position of a NED offset from home: latitude and longitude degrees x 1e7, altitude mm MSL. */
function geodetic(home: HomePosition, ned: Vec3): { lat: number; lon: number; alt: number } {
  const lat = home.latDeg + ((ned[0] / EARTH_RADIUS_M) * 180) / Math.PI;
  const lon = home.lonDeg + ((ned[1] / (EARTH_RADIUS_M * Math.cos((home.latDeg * Math.PI) / 180))) * 180) / Math.PI;
  return {
    lat: clampInt(lat * 1e7, -2147483648, 2147483647),
    lon: clampInt(lon * 1e7, -2147483648, 2147483647),
    alt: clampInt((home.altM - ned[2]) * 1000, -2147483648, 2147483647),
  };
}

/** ISA absolute pressure (hPa) at `altM` above sea level. */
export const isaPressureHpa = (altM: number): number => SEA_LEVEL_HPA * pow(1 - 2.25577e-5 * altM, 5.25588);

function quaternionOf(state: JsonState): readonly [number, number, number, number] {
  return state.attitude.kind === 'quaternion' ? state.attitude.value : [1, 0, 0, 0];
}

/** HIL_SENSOR values of `state` at integer step `step` (the noise draw index) and `timeUsec`. */
export function hilSensor(state: JsonState, timeUsec: number, step: number, options: SensorOptions): MavValues {
  const words = new Uint32Array(4);
  const { noise } = options;
  const sigma = noise === undefined ? NO_NOISE : noise;
  const draw = (axis: number, scale: number): number =>
    noise === undefined ? 0 : scale * gaussian([noise.seed >>> 0, 0x504934], axis, step, words);
  const mag = rotateInverse(quaternionOf(state), options.magNedGauss);
  const altM = options.home.altM - state.position[2];
  return {
    time_usec: timeUsec,
    xacc: state.accelBody[0] + draw(0, sigma.accelMps2),
    yacc: state.accelBody[1] + draw(1, sigma.accelMps2),
    zacc: state.accelBody[2] + draw(2, sigma.accelMps2),
    xgyro: state.gyro[0] + draw(3, sigma.gyroRadps),
    ygyro: state.gyro[1] + draw(4, sigma.gyroRadps),
    zgyro: state.gyro[2] + draw(5, sigma.gyroRadps),
    xmag: mag[0] + draw(6, sigma.magGauss),
    ymag: mag[1] + draw(7, sigma.magGauss),
    zmag: mag[2] + draw(8, sigma.magGauss),
    abs_pressure: isaPressureHpa(altM) + draw(9, sigma.baroHpa),
    diff_pressure: 0,
    pressure_alt: altM,
    temperature: 15 - 0.0065 * altM,
    fields_updated: HIL_SENSOR_FIELDS_UPDATED,
    id: 0,
  };
}

/** HIL_GPS values: 3D fix, HDOP / VDOP 1.0, 10 satellites; NED velocity in cm/s; course over ground 65535 (unknown) below 0.05 m/s. */
export function hilGps(state: JsonState, timeUsec: number, options: SensorOptions): MavValues {
  const [north, east, down] = state.velocity;
  const speed = Math.hypot(north, east);
  const course = speed < 0.05 ? UNKNOWN_COURSE : clampInt((((Math.atan2(east, north) * 180) / Math.PI + 360) % 360) * 100, 0, 35999);
  return {
    time_usec: timeUsec,
    ...geodetic(options.home, state.position),
    eph: 100,
    epv: 100,
    vel: clampInt(speed * 100, 0, 65534),
    vn: clamp16(north * 100),
    ve: clamp16(east * 100),
    vd: clamp16(down * 100),
    cog: course,
    fix_type: 3,
    satellites_visible: 10,
    id: 0,
    yaw: 0,
  };
}

/** HIL_STATE_QUATERNION ground truth (no noise, no airspeed). */
export function hilStateQuaternion(state: JsonState, timeUsec: number, options: SensorOptions): MavValues {
  const [vn, ve, vd] = state.velocity;
  const [ax, ay, az] = state.accelBody;
  const toMilliG = (a: number): number => clamp16((a / STANDARD_GRAVITY) * 1000);
  return {
    time_usec: timeUsec,
    attitude_quaternion: [...quaternionOf(state)],
    rollspeed: state.gyro[0],
    pitchspeed: state.gyro[1],
    yawspeed: state.gyro[2],
    ...geodetic(options.home, state.position),
    vx: clamp16(vn * 100),
    vy: clamp16(ve * 100),
    vz: clamp16(vd * 100),
    ind_airspeed: 0,
    true_airspeed: 0,
    xacc: toMilliG(ax),
    yacc: toMilliG(ay),
    zacc: toMilliG(az),
  };
}
