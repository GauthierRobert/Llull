/** Coordinate transformation between a bundled CRS and geographic WGS 84, and the grid factors (meridian convergence, point scale) at a place. */

import type { CrsDefinition } from './epsgTable';
import { geocentricToGeodetic, geodeticToGeocentric, helmertForward, helmertInverse, type Vec3Tuple } from './geodesy';
import { createProjection } from './projection';
import { DEG, type Projection } from './projectionTypes';
import { WGS84 } from './ellipsoid';
import { powInt } from '../powInt';

const projections = new Map<number, Projection>();

function projectionOf(crs: CrsDefinition): Projection | null {
  if (crs.projection === undefined) return null;
  const cached = projections.get(crs.code);
  if (cached !== undefined) return cached;
  const built = createProjection(crs.datum.ellipsoid, crs.projection);
  projections.set(crs.code, built);
  return built;
}

/** Datum geographic [lon, lat] radians + height -> WGS 84 geographic (radians, metres). EPSG's datum operations are geog2D-domain (as in PROJ): the 3D shift fixes longitude / latitude, the height passes through unchanged. */
function datumToWgs84(crs: CrsDefinition, lon: number, lat: number, h: number): Vec3Tuple {
  const helmert = crs.datum.shift?.helmert ?? null;
  if (helmert === null) return [lon, lat, h];
  const [x, y, z] = geodeticToGeocentric(crs.datum.ellipsoid, lat, lon, h);
  const [xw, yw, zw] = helmertForward(helmert, x, y, z);
  const [latW, lonW] = geocentricToGeodetic(WGS84, xw, yw, zw);
  return [lonW, latW, h];
}

/** WGS 84 geographic -> datum geographic: the exact inverse of `datumToWgs84` (a few fixed-point steps on top of the inverse Helmert). */
function wgs84ToDatum(crs: CrsDefinition, lon: number, lat: number, h: number): Vec3Tuple {
  const helmert = crs.datum.shift?.helmert ?? null;
  if (helmert === null) return [lon, lat, h];
  const [xw, yw, zw] = geodeticToGeocentric(WGS84, lat, lon, h);
  const [x, y, z] = helmertInverse(helmert, xw, yw, zw);
  const [latD, lonD] = geocentricToGeodetic(crs.datum.ellipsoid, x, y, z);
  let guessLon = lonD;
  let guessLat = latD;
  for (let i = 0; i < 6; i++) {
    const [lonBack, latBack] = datumToWgs84(crs, guessLon, guessLat, h);
    const dLon = lon - lonBack;
    const dLat = lat - latBack;
    guessLon += dLon;
    guessLat += dLat;
    if (Math.abs(dLon) + Math.abs(dLat) < 1e-16) break;
  }
  return [guessLon, guessLat, h];
}

/** Coordinates in `crs` ([lon deg, lat deg, h] for geographic, [E, N, h] metres for projected) -> geographic WGS 84 [lon deg, lat deg, h]. */
export function crsToWgs84(crs: CrsDefinition, point: Vec3Tuple): Vec3Tuple {
  const projection = projectionOf(crs);
  const [lon, lat] = projection === null ? [point[0] * DEG, point[1] * DEG] : projection.inverse(point[0], point[1]);
  const [lonW, latW, hW] = datumToWgs84(crs, lon, lat, point[2]);
  return [lonW / DEG, latW / DEG, hW];
}

/** Geographic WGS 84 [lon deg, lat deg, h] -> coordinates in `crs` (see `crsToWgs84`). */
export function wgs84ToCrs(crs: CrsDefinition, point: Vec3Tuple): Vec3Tuple {
  const [lon, lat, h] = wgs84ToDatum(crs, point[0] * DEG, point[1] * DEG, point[2]);
  const projection = projectionOf(crs);
  if (projection === null) return [lon / DEG, lat / DEG, h];
  const [easting, northing] = projection.forward(lon, lat);
  return [easting, northing, h];
}

export interface GridFactors {
  /** Meridian convergence, degrees: clockwise angle from true north to grid north (positive east of the central meridian in the north). */
  readonly convergenceDeg: number;
  /** Point scale factor of the projection along the meridian (grid distance / ellipsoid distance). */
  readonly scaleFactor: number;
}

const STEP_RAD = 1e-5 * DEG;

/** Convergence and point scale of `crs` at a WGS 84 position (central differences along the meridian; geographic CRS: 0 and 1). */
export function gridFactors(crs: CrsDefinition, longitudeDeg: number, latitudeDeg: number): GridFactors {
  const projection = projectionOf(crs);
  if (projection === null) return { convergenceDeg: 0, scaleFactor: 1 };
  const [lon, lat] = wgs84ToDatum(crs, longitudeDeg * DEG, latitudeDeg * DEG, 0);
  const north = projection.forward(lon, Math.min(lat + STEP_RAD, Math.PI / 2 - 1e-9));
  const south = projection.forward(lon, Math.max(lat - STEP_RAD, -Math.PI / 2 + 1e-9));
  const dE = north[0] - south[0];
  const dN = north[1] - south[1];
  const { a, e2 } = crs.datum.ellipsoid;
  const sinLat = Math.sin(lat);
  const meridianRadius = (a * (1 - e2)) / powInt(Math.sqrt(1 - e2 * sinLat * sinLat), 3);
  const span = Math.min(lat + STEP_RAD, Math.PI / 2 - 1e-9) - Math.max(lat - STEP_RAD, -Math.PI / 2 + 1e-9);
  return { convergenceDeg: Math.atan2(-dE, dN) / DEG, scaleFactor: Math.hypot(dE, dN) / (meridianRadius * span) };
}
