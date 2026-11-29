/** Lambert azimuthal equal area, ellipsoidal oblique aspect (EPSG method 9820). */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';

export interface LambertAzimuthalParams {
  readonly latitudeOrigin: number;
  readonly longitudeOrigin: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
}

export function lambertAzimuthalEqualArea(ellipsoid: Ellipsoid, p: LambertAzimuthalParams): Projection {
  const { e, e2, a } = ellipsoid;
  const q = (phi: number): number => {
    const s = Math.sin(phi);
    return (1 - e2) * (s / (1 - e2 * s * s) - Math.log((1 - e * s) / (1 + e * s)) / (2 * e));
  };
  const qPole = q(Math.PI / 2);
  const beta0 = Math.asin(q(p.latitudeOrigin) / qPole);
  const sinBeta0 = Math.sin(beta0);
  const cosBeta0 = Math.cos(beta0);
  const rq = a * Math.sqrt(qPole / 2);
  const d = (a * Math.cos(p.latitudeOrigin)) / Math.sqrt(1 - e2 * Math.sin(p.latitudeOrigin) ** 2) / (rq * cosBeta0);

  const authalicToGeodetic = (beta: number): number => {
    let phi =
      beta +
      (e2 / 3 + (31 * e2 * e2) / 180 + (517 * e2 * e2 * e2) / 5040) * Math.sin(2 * beta) +
      ((23 * e2 * e2) / 360 + (251 * e2 * e2 * e2) / 3780) * Math.sin(4 * beta) +
      ((761 * e2 * e2 * e2) / 45360) * Math.sin(6 * beta);
    const target = qPole * Math.sin(beta);
    for (let i = 0; i < 8; i++) {
      const s = Math.sin(phi);
      const w = 1 - e2 * s * s;
      const delta = ((w * w) / (2 * Math.cos(phi))) * (target / (1 - e2) - s / w + Math.log((1 - e * s) / (1 + e * s)) / (2 * e));
      phi += delta;
      if (Math.abs(delta) < 1e-15) break;
    }
    return phi;
  };

  return {
    forward(longitude, latitude) {
      const dLambda = longitude - p.longitudeOrigin;
      const beta = Math.asin(q(latitude) / qPole);
      const denominator = 1 + sinBeta0 * Math.sin(beta) + cosBeta0 * Math.cos(beta) * Math.cos(dLambda);
      const b = rq * Math.sqrt(2 / denominator);
      return [
        p.falseEasting + b * d * Math.cos(beta) * Math.sin(dLambda),
        p.falseNorthing + (b / d) * (cosBeta0 * Math.sin(beta) - sinBeta0 * Math.cos(beta) * Math.cos(dLambda)),
      ];
    },
    inverse(easting, northing) {
      const x = easting - p.falseEasting;
      const y = northing - p.falseNorthing;
      const rho = Math.hypot(x / d, d * y);
      if (rho < 1e-12) return [p.longitudeOrigin, p.latitudeOrigin];
      const c = 2 * Math.asin(Math.min(1, rho / (2 * rq)));
      const beta = Math.asin(Math.max(-1, Math.min(1, Math.cos(c) * sinBeta0 + (d * y * Math.sin(c) * cosBeta0) / rho)));
      const longitude =
        p.longitudeOrigin + Math.atan2(x * Math.sin(c), d * rho * cosBeta0 * Math.cos(c) - d * d * y * sinBeta0 * Math.sin(c));
      return [longitude, authalicToGeodetic(beta)];
    },
  };
}
