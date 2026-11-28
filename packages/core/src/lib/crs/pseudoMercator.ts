/** Popular Visualisation Pseudo-Mercator (EPSG method 1024): spherical Mercator on the ellipsoid's semi-major axis, applied to the geodetic latitude. */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';

export function pseudoMercator(ellipsoid: Ellipsoid): Projection {
  const { a } = ellipsoid;
  return {
    forward: (longitude, latitude) => [a * longitude, a * Math.asinh(Math.tan(latitude))],
    inverse: (easting, northing) => [easting / a, Math.atan(Math.sinh(northing / a))],
  };
}
