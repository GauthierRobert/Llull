/** Swiss oblique Mercator: the Gauss double projection onto the oblique cylinder of the Swiss national grids (PROJ `somerc`; equals EPSG 9815 with azimuth 90). */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';
import { powInt } from '../powInt';

export interface SwissObliqueMercatorParams {
  readonly latitudeOrigin: number;
  readonly longitudeOrigin: number;
  readonly scale: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
}

export function swissObliqueMercator(ellipsoid: Ellipsoid, p: SwissObliqueMercatorParams): Projection {
  const { e, e2, a } = ellipsoid;
  const sinOrigin = Math.sin(p.latitudeOrigin);
  const cosOrigin = Math.cos(p.latitudeOrigin);
  const alpha = Math.sqrt(1 + (e2 * powInt(cosOrigin, 4)) / (1 - e2));
  const b0 = Math.asin(sinOrigin / alpha);
  const sinB0 = Math.sin(b0);
  const cosB0 = Math.cos(b0);
  const isometric = (phi: number): number => Math.log(Math.tan(Math.PI / 4 + phi / 2));
  const k = isometric(b0) - alpha * isometric(p.latitudeOrigin) + alpha * e * Math.atanh(e * sinOrigin);
  const radius = (a * p.scale * Math.sqrt(1 - e2)) / (1 - e2 * sinOrigin * sinOrigin);

  return {
    forward(longitude, latitude) {
      const s = alpha * isometric(latitude) - alpha * e * Math.atanh(e * Math.sin(latitude)) + k;
      const b = 2 * Math.atan(Math.exp(s)) - Math.PI / 2;
      const l = alpha * (longitude - p.longitudeOrigin);
      const bBar = Math.asin(cosB0 * Math.sin(b) - sinB0 * Math.cos(b) * Math.cos(l));
      const lBar = Math.atan2(Math.cos(b) * Math.sin(l), sinB0 * Math.sin(b) + cosB0 * Math.cos(b) * Math.cos(l));
      return [p.falseEasting + radius * lBar, p.falseNorthing + radius * Math.atanh(Math.sin(bBar))];
    },
    inverse(easting, northing) {
      const lBar = (easting - p.falseEasting) / radius;
      const bBar = 2 * Math.atan(Math.exp((northing - p.falseNorthing) / radius)) - Math.PI / 2;
      const b = Math.asin(cosB0 * Math.sin(bBar) + sinB0 * Math.cos(bBar) * Math.cos(lBar));
      const l = Math.atan2(Math.cos(bBar) * Math.sin(lBar), cosB0 * Math.cos(bBar) * Math.cos(lBar) - sinB0 * Math.sin(bBar));
      const target = (isometric(b) - k) / alpha;
      let phi = b;
      for (let i = 0; i < 20; i++) {
        const next = 2 * Math.atan(Math.exp(target + e * Math.atanh(e * Math.sin(phi)))) - Math.PI / 2;
        const done = Math.abs(next - phi) < 1e-15;
        phi = next;
        if (done) break;
      }
      return [p.longitudeOrigin + l / alpha, phi];
    },
  };
}
