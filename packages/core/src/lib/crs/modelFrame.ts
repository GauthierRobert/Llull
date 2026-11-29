/** The model <-> grid frame of a site CRS: document units to metres, origin, grid rotation and the optional ground scale. */

import type { CrsDefinition } from './epsgTable';
import { crsToWgs84, gridFactors } from './transform';
import type { Vec3Tuple } from './geodesy';
import { DEG } from './projectionTypes';

/** `SiteContext.crs`: where the model origin sits on a bundled EPSG CRS. */
export interface SiteCrs {
  readonly epsg: number;
  /** [easting, northing] in metres (degrees [lon, lat] for a geographic CRS) of the model origin. */
  readonly originGrid: readonly [number, number];
  /** Height of the model Z = 0 plane in the CRS's vertical, metres. */
  readonly originHeight: number;
  /** Degrees counter-clockwise (seen from +Z) from the model +Y axis to GRID north. */
  readonly gridRotationDeg: number;
  /** `grid`: model lengths are grid lengths; `ground`: model lengths are ground lengths (grid = ground x point scale at the origin). */
  readonly scaleMode: 'grid' | 'ground';
  /** How the origin was chosen: `site` = projected from the site latitude / longitude (follows a site change), `explicit` = given. Absent (older documents) = `explicit`. */
  readonly originSource?: 'site' | 'explicit';
  /** How the grid rotation was chosen: `default` = site north angle minus the meridian convergence (follows a site change), `explicit` = given. Absent = `explicit`. */
  readonly gridRotationSource?: 'default' | 'explicit';
}

export interface ModelFrame {
  /** Model point (document units) -> [E, N, H] in the site CRS (metres). */
  toGrid(point: Vec3Tuple): Vec3Tuple;
  /** [E, N, H] in the site CRS -> model point (document units). */
  fromGrid(point: Vec3Tuple): Vec3Tuple;
}

/** The frame of `site` for a document whose unit is `metresPerUnit` metres. */
export function makeModelFrame(crs: CrsDefinition, site: SiteCrs, metresPerUnit: number): ModelFrame {
  const theta = site.gridRotationDeg * DEG;
  const cos = Math.cos(theta);
  const sin = Math.sin(theta);
  let scale = 1;
  if (site.scaleMode === 'ground') {
    const [lon, lat] = crsToWgs84(crs, [site.originGrid[0], site.originGrid[1], 0]);
    scale = gridFactors(crs, lon, lat).scaleFactor;
  }
  const k = metresPerUnit * scale;
  return {
    toGrid: ([x, y, z]) => [
      site.originGrid[0] + k * (x * cos + y * sin),
      site.originGrid[1] + k * (-x * sin + y * cos),
      site.originHeight + z * metresPerUnit,
    ],
    fromGrid: ([easting, northing, height]) => {
      const dE = (easting - site.originGrid[0]) / k;
      const dN = (northing - site.originGrid[1]) / k;
      return [dE * cos - dN * sin, dE * sin + dN * cos, (height - site.originHeight) / metresPerUnit];
    },
  };
}

/** WGS 84 [lon, lat] of a site origin and the default grid rotation for a site whose true north is `northAngleDeg` from the model +Y axis. */
export function defaultGridRotation(crs: CrsDefinition, originGrid: readonly [number, number], northAngleDeg: number): number {
  const [lon, lat] = crsToWgs84(crs, [originGrid[0], originGrid[1], 0]);
  return northAngleDeg - gridFactors(crs, lon, lat).convergenceDeg;
}
