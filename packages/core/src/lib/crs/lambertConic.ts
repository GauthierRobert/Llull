/** Lambert conic conformal: 1SP (EPSG 9801), 2SP (9802) and the Belgian 2SP variant (9803, with the 29.2985 arc-second grid rotation). */

import type { Ellipsoid } from './ellipsoid';
import type { Projection } from './projectionTypes';
import { pow } from '../pow';

export interface LambertConicParams {
  /** Latitude of natural origin (1SP) or of the false origin (2SP). */
  readonly latitudeOrigin: number;
  readonly longitudeOrigin: number;
  /** 1SP only: scale factor at the natural origin (2SP: 1). */
  readonly scale: number;
  /** 2SP only: standard parallels; absent for 1SP. */
  readonly parallels?: readonly [number, number];
  readonly falseEasting: number;
  readonly falseNorthing: number;
  /** Belgian variant: rotation alpha of the grid, radians. */
  readonly gridRotation?: number;
}

export function lambertConic(ellipsoid: Ellipsoid, p: LambertConicParams): Projection {
  const { e, a } = ellipsoid;
  const m = (phi: number): number => Math.cos(phi) / Math.sqrt(1 - ellipsoid.e2 * Math.sin(phi) ** 2);
  const t = (phi: number): number => {
    const s = e * Math.sin(phi);
    return Math.tan(Math.PI / 4 - phi / 2) / pow((1 - s) / (1 + s), e / 2);
  };
  const t0 = t(p.latitudeOrigin);
  let n: number;
  let f: number;
  if (p.parallels === undefined) {
    n = Math.sin(p.latitudeOrigin);
    f = m(p.latitudeOrigin) / (n * pow(t0, n));
  } else {
    const [phi1, phi2] = p.parallels;
    const m1 = m(phi1);
    const m2 = m(phi2);
    const t1 = t(phi1);
    const t2 = t(phi2);
    n = Math.abs(phi1 - phi2) < 1e-14 ? Math.sin(phi1) : (Math.log(m1) - Math.log(m2)) / (Math.log(t1) - Math.log(t2));
    f = m1 / (n * pow(t1, n));
  }
  const rho = (tValue: number): number => (tValue === 0 ? 0 : a * f * p.scale * pow(tValue, n));
  const rhoOrigin = rho(t0);
  const alpha = p.gridRotation ?? 0;

  return {
    forward(longitude, latitude) {
      const r = rho(t(latitude));
      const theta = n * (longitude - p.longitudeOrigin) - alpha;
      return [p.falseEasting + r * Math.sin(theta), p.falseNorthing + rhoOrigin - r * Math.cos(theta)];
    },
    inverse(easting, northing) {
      const dx = easting - p.falseEasting;
      const dy = rhoOrigin - (northing - p.falseNorthing);
      const sign = n < 0 ? -1 : 1;
      const r = sign * Math.hypot(dx, dy);
      const tPrime = pow(r / (a * f * p.scale), 1 / n);
      const theta = Math.atan2(sign * dx, sign * dy) + alpha;
      let phi = Math.PI / 2 - 2 * Math.atan(tPrime);
      for (let i = 0; i < 12; i++) {
        const s = e * Math.sin(phi);
        const next = Math.PI / 2 - 2 * Math.atan(tPrime * pow((1 - s) / (1 + s), e / 2));
        const done = Math.abs(next - phi) < 1e-15;
        phi = next;
        if (done) break;
      }
      return [theta / n + p.longitudeOrigin, phi];
    },
  };
}
