/** Transverse Mercator, Krüger series of order 6 (EPSG method 9807; the series of EPSG GN 7-2 extended as in PROJ `etmerc`, Karney 2011). */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';
import { powInt } from '../powInt';

export interface TransverseMercatorParams {
  readonly latitudeOrigin: number;
  readonly longitudeOrigin: number;
  readonly scale: number;
  readonly falseEasting: number;
  readonly falseNorthing: number;
}

interface Series {
  readonly rectifyingRadius: number;
  readonly alpha: readonly number[];
  readonly beta: readonly number[];
}

function series(n: number, a: number): Series {
  const n2 = powInt(n, 2);
  const n3 = powInt(n, 3);
  const n4 = powInt(n, 4);
  const n5 = powInt(n, 5);
  const n6 = powInt(n, 6);
  return {
    rectifyingRadius: (a / (1 + n)) * (1 + n2 / 4 + n4 / 64 + n6 / 256),
    alpha: [
      n / 2 - (2 * n2) / 3 + (5 * n3) / 16 + (41 * n4) / 180 - (127 * n5) / 288 + (7891 * n6) / 37800,
      (13 * n2) / 48 - (3 * n3) / 5 + (557 * n4) / 1440 + (281 * n5) / 630 - (1983433 * n6) / 1935360,
      (61 * n3) / 240 - (103 * n4) / 140 + (15061 * n5) / 26880 + (167603 * n6) / 181440,
      (49561 * n4) / 161280 - (179 * n5) / 168 + (6601661 * n6) / 7257600,
      (34729 * n5) / 80640 - (3418889 * n6) / 1995840,
      (212378941 * n6) / 319334400,
    ],
    beta: [
      n / 2 - (2 * n2) / 3 + (37 * n3) / 96 - n4 / 360 - (81 * n5) / 512 + (96199 * n6) / 604800,
      n2 / 48 + n3 / 15 - (437 * n4) / 1440 + (46 * n5) / 105 - (1118711 * n6) / 3870720,
      (17 * n3) / 480 - (37 * n4) / 840 - (209 * n5) / 4480 + (5569 * n6) / 90720,
      (4397 * n4) / 161280 - (11 * n5) / 504 - (830251 * n6) / 7257600,
      (4583 * n5) / 161280 - (108847 * n6) / 3991680,
      (20648693 * n6) / 638668800,
    ],
  };
}

export function transverseMercator(ellipsoid: Ellipsoid, p: TransverseMercatorParams): Projection {
  const { e, e2 } = ellipsoid;
  const n = ellipsoid.f / (2 - ellipsoid.f);
  const { rectifyingRadius, alpha, beta } = series(n, ellipsoid.a);
  const scaledRadius = p.scale * rectifyingRadius;

  const conformalTau = (tau: number): number => {
    const sigma = Math.sinh(e * Math.atanh((e * tau) / Math.sqrt(1 + tau * tau)));
    return tau * Math.sqrt(1 + sigma * sigma) - sigma * Math.sqrt(1 + tau * tau);
  };

  const toGauss = (longitude: number, latitude: number): readonly [number, number] => {
    const tauPrime = conformalTau(Math.tan(latitude));
    const xiPrime = Math.atan2(tauPrime, Math.cos(longitude));
    const etaPrime = Math.asinh(Math.sin(longitude) / Math.hypot(tauPrime, Math.cos(longitude)));
    let xi = xiPrime;
    let eta = etaPrime;
    for (let j = 1; j <= 6; j++) {
      const a = alpha[j - 1] as number;
      xi += a * Math.sin(2 * j * xiPrime) * Math.cosh(2 * j * etaPrime);
      eta += a * Math.cos(2 * j * xiPrime) * Math.sinh(2 * j * etaPrime);
    }
    return [xi, eta];
  };
  const xiOrigin = toGauss(0, p.latitudeOrigin)[0];

  return {
    forward(longitude, latitude) {
      const [xi, eta] = toGauss(longitude - p.longitudeOrigin, latitude);
      return [p.falseEasting + scaledRadius * eta, p.falseNorthing + scaledRadius * (xi - xiOrigin)];
    },
    inverse(easting, northing) {
      const xi = (northing - p.falseNorthing) / scaledRadius + xiOrigin;
      const eta = (easting - p.falseEasting) / scaledRadius;
      let xiPrime = xi;
      let etaPrime = eta;
      for (let j = 1; j <= 6; j++) {
        const b = beta[j - 1] as number;
        xiPrime -= b * Math.sin(2 * j * xi) * Math.cosh(2 * j * eta);
        etaPrime -= b * Math.cos(2 * j * xi) * Math.sinh(2 * j * eta);
      }
      const tauPrime = Math.sin(xiPrime) / Math.hypot(Math.sinh(etaPrime), Math.cos(xiPrime));
      const longitude = Math.atan2(Math.sinh(etaPrime), Math.cos(xiPrime));
      let tau = tauPrime;
      for (let i = 0; i < 8; i++) {
        const tauI = conformalTau(tau);
        const delta =
          ((tauPrime - tauI) / Math.sqrt(1 + tauI * tauI)) * ((1 + (1 - e2) * tau * tau) / ((1 - e2) * Math.sqrt(1 + tau * tau)));
        tau += delta;
        if (Math.abs(delta) < 1e-15) break;
      }
      return [longitude + p.longitudeOrigin, Math.atan(tau)];
    },
  };
}
