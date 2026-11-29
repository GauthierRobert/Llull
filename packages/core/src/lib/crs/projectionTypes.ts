/** Map projection contract: radians in / out for geographic angles, metres for grid coordinates (false easting / northing included). */

export interface Projection {
  /** [longitude, latitude] radians -> [easting, northing] metres. */
  forward(longitude: number, latitude: number): readonly [number, number];
  /** [easting, northing] metres -> [longitude, latitude] radians. */
  inverse(easting: number, northing: number): readonly [number, number];
}

export const DEG = Math.PI / 180;
