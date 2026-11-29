/** Geodetic <-> geocentric conversion (EPSG 9602) and the 7-parameter Helmert datum shifts (EPSG 9603 / 9606 / 9607). */

import type { Ellipsoid } from './ellipsoid';

export type Vec3Tuple = readonly [number, number, number];

const ARCSEC_TO_RAD = Math.PI / 648000;

/** Geodetic latitude / longitude (radians) and ellipsoidal height (m) to geocentric X, Y, Z (m). */
export function geodeticToGeocentric(ellipsoid: Ellipsoid, latitude: number, longitude: number, height: number): Vec3Tuple {
  const sinLat = Math.sin(latitude);
  const nu = ellipsoid.a / Math.sqrt(1 - ellipsoid.e2 * sinLat * sinLat);
  const radius = (nu + height) * Math.cos(latitude);
  return [radius * Math.cos(longitude), radius * Math.sin(longitude), (nu * (1 - ellipsoid.e2) + height) * sinLat];
}

/** Geocentric X, Y, Z (m) to [latitude, longitude] (radians) and ellipsoidal height (m); iterative, converged to 1e-15 rad. */
export function geocentricToGeodetic(ellipsoid: Ellipsoid, x: number, y: number, z: number): Vec3Tuple {
  const p = Math.hypot(x, y);
  const longitude = Math.atan2(y, x);
  const b = ellipsoid.a * (1 - ellipsoid.f);
  if (p < 1e-9) return [z >= 0 ? Math.PI / 2 : -Math.PI / 2, longitude, Math.abs(z) - b];
  let latitude = Math.atan2(z, p * (1 - ellipsoid.e2));
  for (let i = 0; i < 30; i++) {
    const sinLat = Math.sin(latitude);
    const nu = ellipsoid.a / Math.sqrt(1 - ellipsoid.e2 * sinLat * sinLat);
    const next = Math.atan2(z + ellipsoid.e2 * nu * sinLat, p);
    const done = Math.abs(next - latitude) < 1e-15;
    latitude = next;
    if (done) break;
  }
  const sinLat = Math.sin(latitude);
  const height = p * Math.cos(latitude) + z * sinLat - ellipsoid.a * Math.sqrt(1 - ellipsoid.e2 * sinLat * sinLat);
  return [latitude, longitude, height];
}

/** EPSG rotation conventions: 9606 position vector, 9607 coordinate frame (opposite rotation sign); 9603 = translations only. */
type HelmertConvention = 'position_vector' | 'coordinate_frame';

/** 7-parameter shift FROM the datum TO WGS 84 in EPSG units (metres, arc-seconds, parts per million). */
export interface HelmertParams {
  /** EPSG coordinate operation method code: 9603 geocentric translations, 9606 position vector, 9607 coordinate frame. */
  readonly methodCode: 9603 | 9606 | 9607;
  readonly convention: HelmertConvention;
  readonly tx: number;
  readonly ty: number;
  readonly tz: number;
  readonly rxArcsec: number;
  readonly ryArcsec: number;
  readonly rzArcsec: number;
  readonly ppm: number;
}

type Matrix3 = readonly [number, number, number, number, number, number, number, number, number];

/** (1 + s) * R for the small-angle rotation matrix of EPSG 9606 / 9607. */
function helmertMatrix(h: HelmertParams): Matrix3 {
  const sign = h.convention === 'position_vector' ? 1 : -1;
  const rx = sign * h.rxArcsec * ARCSEC_TO_RAD;
  const ry = sign * h.ryArcsec * ARCSEC_TO_RAD;
  const rz = sign * h.rzArcsec * ARCSEC_TO_RAD;
  const m = 1 + h.ppm * 1e-6;
  return [m, -m * rz, m * ry, m * rz, m, -m * rx, -m * ry, m * rx, m];
}

function applyMatrix(m: Matrix3, x: number, y: number, z: number): Vec3Tuple {
  return [m[0] * x + m[1] * y + m[2] * z, m[3] * x + m[4] * y + m[5] * z, m[6] * x + m[7] * y + m[8] * z];
}

function invertMatrix(m: Matrix3): Matrix3 {
  const [a, b, c, d, e, f, g, h, i] = m;
  const c00 = e * i - f * h;
  const c01 = f * g - d * i;
  const c02 = d * h - e * g;
  const det = a * c00 + b * c01 + c * c02;
  return [
    c00 / det,
    (c * h - b * i) / det,
    (b * f - c * e) / det,
    c01 / det,
    (a * i - c * g) / det,
    (c * d - a * f) / det,
    c02 / det,
    (b * g - a * h) / det,
    (a * e - b * d) / det,
  ];
}

/** Geocentric coordinates in the datum -> geocentric WGS 84. */
export function helmertForward(h: HelmertParams, x: number, y: number, z: number): Vec3Tuple {
  const [rx, ry, rz] = applyMatrix(helmertMatrix(h), x, y, z);
  return [rx + h.tx, ry + h.ty, rz + h.tz];
}

/** Geocentric WGS 84 -> geocentric coordinates in the datum (exact inverse of `helmertForward`). */
export function helmertInverse(h: HelmertParams, x: number, y: number, z: number): Vec3Tuple {
  return applyMatrix(invertMatrix(helmertMatrix(h)), x - h.tx, y - h.ty, z - h.tz);
}
