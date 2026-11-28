/** Reference ellipsoids of the bundled EPSG subset (semi-major axis in metres, inverse flattening as EPSG lists them). */

export interface Ellipsoid {
  readonly name: string;
  /** Semi-major axis, metres. */
  readonly a: number;
  /** Inverse flattening (0 never occurs: no sphere is bundled). */
  readonly inverseFlattening: number;
  /** Flattening. */
  readonly f: number;
  /** First eccentricity squared. */
  readonly e2: number;
  /** First eccentricity. */
  readonly e: number;
}

export function makeEllipsoid(name: string, a: number, inverseFlattening: number): Ellipsoid {
  const f = 1 / inverseFlattening;
  const e2 = f * (2 - f);
  return { name, a, inverseFlattening, f, e2, e: Math.sqrt(e2) };
}

export const WGS84 = makeEllipsoid('WGS 84', 6378137, 298.257223563);
export const GRS80 = makeEllipsoid('GRS 1980', 6378137, 298.257222101);
export const AIRY_1830 = makeEllipsoid('Airy 1830', 6377563.396, 299.3249646);
export const BESSEL_1841 = makeEllipsoid('Bessel 1841', 6377397.155, 299.1528128);
export const INTERNATIONAL_1924 = makeEllipsoid('International 1924', 6378388, 297);
