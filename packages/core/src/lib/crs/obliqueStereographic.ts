/** Oblique stereographic on the conformal sphere (EPSG method 9809, Gauss conformal double projection). */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';
import { pow } from '../pow';
import { powInt } from '../powInt';

export interface ObliqueStereographicParams {
  readonly latitudeOrigin: number;
  readonly longitudeOrigin: number;
  readonly scale: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
}

export function obliqueStereographic(ellipsoid: Ellipsoid, p: ObliqueStereographicParams): Projection {
  const { e, e2, a } = ellipsoid;
  const sinOrigin = Math.sin(p.latitudeOrigin);
  const cosOrigin = Math.cos(p.latitudeOrigin);
  const w0 = Math.sqrt(1 - e2 * sinOrigin * sinOrigin);
  const rho0 = (a * (1 - e2)) / (w0 * w0 * w0);
  const nu0 = a / w0;
  const radius = Math.sqrt(rho0 * nu0);
  const n = Math.sqrt(1 + (e2 * powInt(cosOrigin, 4)) / (1 - e2));
  const conformalW = (sinPhi: number): number => pow(((1 + sinPhi) / (1 - sinPhi)) * pow((1 - e * sinPhi) / (1 + e * sinPhi), e), n);
  const w1 = conformalW(sinOrigin);
  const sinChi1 = (w1 - 1) / (w1 + 1);
  const c = ((n + sinOrigin) * (1 - sinChi1)) / ((n - sinOrigin) * (1 + sinChi1));
  const chi0 = Math.asin((c * w1 - 1) / (c * w1 + 1));
  const sinChi0 = Math.sin(chi0);
  const cosChi0 = Math.cos(chi0);
  const k2R = 2 * radius * p.scale;

  return {
    forward(longitude, latitude) {
      const w = c * conformalW(Math.sin(latitude));
      const chi = Math.asin((w - 1) / (w + 1));
      const dLambda = n * (longitude - p.longitudeOrigin);
      const b = 1 + sinChi0 * Math.sin(chi) + cosChi0 * Math.cos(chi) * Math.cos(dLambda);
      return [
        p.falseEasting + (k2R * Math.cos(chi) * Math.sin(dLambda)) / b,
        p.falseNorthing + (k2R * (Math.sin(chi) * cosChi0 - Math.cos(chi) * sinChi0 * Math.cos(dLambda))) / b,
      ];
    },
    inverse(easting, northing) {
      const x = easting - p.falseEasting;
      const y = northing - p.falseNorthing;
      const g = k2R * Math.tan(Math.PI / 4 - chi0 / 2);
      const h = 2 * k2R * Math.tan(chi0) + g;
      const i = Math.atan2(x, h + y);
      const j = Math.atan2(x, g - y) - i;
      const chi = chi0 + 2 * Math.atan((y - x * Math.tan(j / 2)) / k2R);
      const dLambda = j + 2 * i;
      const psi = Math.log((1 + Math.sin(chi)) / (c * (1 - Math.sin(chi)))) / (2 * n);
      let phi = chi;
      for (let iteration = 0; iteration < 20; iteration++) {
        const s = e * Math.sin(phi);
        const psiI = Math.log(Math.tan(phi / 2 + Math.PI / 4) * pow((1 - s) / (1 + s), e / 2));
        const delta = ((psiI - psi) * (Math.cos(phi) * (1 - e2 * Math.sin(phi) ** 2))) / (1 - e2);
        phi -= delta;
        if (Math.abs(delta) < 1e-15) break;
      }
      return [dLambda / n + p.longitudeOrigin, phi];
    },
  };
}
