import { describe, expect, it } from 'vitest';
import { AIRY_1830, BESSEL_1841, GRS80, WGS84, makeEllipsoid } from '@lib/crs/ellipsoid';
import { geocentricToGeodetic, geodeticToGeocentric, helmertForward, helmertInverse } from '@lib/crs/geodesy';
import { lambertAzimuthalEqualArea } from '@lib/crs/lambertAzimuthalEqualArea';
import { lambertConic } from '@lib/crs/lambertConic';
import { obliqueStereographic } from '@lib/crs/obliqueStereographic';
import { pseudoMercator } from '@lib/crs/pseudoMercator';
import { DEG } from '@lib/crs/projectionTypes';
import { transverseMercator } from '@lib/crs/transverseMercator';

const dms = (d: number, m = 0, s = 0): number => (d + m / 60 + s / 3600) * DEG;
const FT_US = 1200 / 3937;

describe('EPSG Guidance Note 7-2 worked examples', () => {
  it('transverse Mercator: OSGB36 / British National Grid (section 3.3.1)', () => {
    const tm = transverseMercator(AIRY_1830, {
      latitudeOrigin: 49 * DEG,
      longitudeOrigin: -2 * DEG,
      scale: 0.9996012717,
      falseEasting: 400000,
      falseNorthing: -100000,
    });
    const [e, n] = tm.forward(dms(0, 30), dms(50, 30));
    expect(e).toBeCloseTo(577274.99, 1);
    expect(n).toBeCloseTo(69740.5, 1);
    const [lon, lat] = tm.inverse(577274.99, 69740.5);
    expect(lon / DEG).toBeCloseTo(0.5, 6);
    expect(lat / DEG).toBeCloseTo(50.5, 6);
  });

  it('Lambert conic conformal 2SP: NAD27 / Texas South Central (section 3.3.2)', () => {
    const clarke1866 = makeEllipsoid('Clarke 1866', 6378206.4, 294.97869821);
    const lcc = lambertConic(clarke1866, {
      latitudeOrigin: dms(27, 50),
      longitudeOrigin: -99 * DEG,
      scale: 1,
      parallels: [dms(28, 23), dms(30, 17)],
      falseEasting: 2000000 * FT_US,
      falseNorthing: 0,
    });
    const [e, n] = lcc.forward(-96 * DEG, dms(28, 30));
    expect(e / FT_US).toBeCloseTo(2963503.91, 1);
    expect(n / FT_US).toBeCloseTo(254759.8, 1);
    const [lon, lat] = lcc.inverse(2963503.91 * FT_US, 254759.8 * FT_US);
    expect(lon / DEG).toBeCloseTo(-96, 6);
    expect(lat / DEG).toBeCloseTo(28.5, 6);
  });

  it('oblique stereographic: Amersfoort / RD New (section 3.3.3)', () => {
    const sterea = obliqueStereographic(BESSEL_1841, {
      latitudeOrigin: dms(52, 9, 22.178),
      longitudeOrigin: dms(5, 23, 15.5),
      scale: 0.9999079,
      falseEasting: 155000,
      falseNorthing: 463000,
    });
    const [e, n] = sterea.forward(6 * DEG, 53 * DEG);
    expect(e).toBeCloseTo(196105.283, 2);
    expect(n).toBeCloseTo(557057.739, 2);
    const [lon, lat] = sterea.inverse(196105.283, 557057.739);
    expect(lon / DEG).toBeCloseTo(6, 8);
    expect(lat / DEG).toBeCloseTo(53, 8);
  });

  it('Lambert azimuthal equal area: ETRS89-extended / LAEA Europe (section 3.3.4)', () => {
    const laea = lambertAzimuthalEqualArea(makeEllipsoid('GRS 1980 (GN 7-2)', 6378137, 298.2572221), {
      latitudeOrigin: 52 * DEG,
      longitudeOrigin: 10 * DEG,
      falseEasting: 4321000,
      falseNorthing: 3210000,
    });
    const [e, n] = laea.forward(5 * DEG, 50 * DEG);
    expect(e).toBeCloseTo(3962799.45, 1);
    expect(n).toBeCloseTo(2999718.85, 1);
    const [lon, lat] = laea.inverse(3962799.45, 2999718.85);
    expect(lon / DEG).toBeCloseTo(5, 6);
    expect(lat / DEG).toBeCloseTo(50, 6);
  });

  it('Popular Visualisation Pseudo-Mercator (section 1.3.3)', () => {
    const merc = pseudoMercator(WGS84);
    const [e, n] = merc.forward(-dms(100, 20), dms(24, 22, 54.433));
    expect(e).toBeCloseTo(-11169055.58, 1);
    expect(n).toBeCloseTo(2800000.0, 1);
    const [lon, lat] = merc.inverse(-11169055.58, 2800000);
    expect(lon / DEG).toBeCloseTo(-dms(100, 20) / DEG, 7);
    expect(lat / DEG).toBeCloseTo(dms(24, 22, 54.433) / DEG, 7);
  });

  it('geodetic <-> geocentric (section 2.2.1 example on GRS 1980: 53 48 33.82 N, 2 07 46.38 E, 73.00 m)', () => {
    const lat = dms(53, 48, 33.82);
    const lon = dms(2, 7, 46.38);
    const [x, y, z] = geodeticToGeocentric(WGS84, lat, lon, 73);
    expect(x).toBeCloseTo(3771793.968, 2);
    expect(y).toBeCloseTo(140253.342, 2);
    expect(z).toBeCloseTo(5124304.349, 2);
    const [lat2, lon2, h2] = geocentricToGeodetic(WGS84, x, y, z);
    expect(lat2).toBeCloseTo(lat, 12);
    expect(lon2).toBeCloseTo(lon, 12);
    expect(h2).toBeCloseTo(73, 6);
    expect(geocentricToGeodetic(GRS80, 0, 0, 7000000)[0]).toBeCloseTo(Math.PI / 2, 12);
  });

  it('Helmert 7-parameter shift WGS 72 -> WGS 84, position vector and coordinate frame (sections 2.4.3.1 / 2.4.3.2)', () => {
    const params = {
      methodCode: 9606 as const,
      convention: 'position_vector' as const,
      tx: 0,
      ty: 0,
      tz: 4.5,
      rxArcsec: 0,
      ryArcsec: 0,
      rzArcsec: 0.554,
      ppm: 0.219,
    };
    const [x, y, z] = helmertForward(params, 3657660.66, 255768.55, 5201382.11);
    expect(Math.abs(x - 3657660.78)).toBeLessThan(0.01);
    expect(Math.abs(y - 255778.43)).toBeLessThan(0.01);
    expect(Math.abs(z - 5201387.75)).toBeLessThan(0.01);
    // coordinate frame convention with the opposite rotation sign gives the same shift
    const frame = helmertForward(
      { ...params, methodCode: 9607, convention: 'coordinate_frame', rzArcsec: -0.554 },
      3657660.66,
      255768.55,
      5201382.11,
    );
    expect(frame[1]).toBeCloseTo(y, 9);
    const [bx, by, bz] = helmertInverse(params, x, y, z);
    expect(bx).toBeCloseTo(3657660.66, 8);
    expect(by).toBeCloseTo(255768.55, 8);
    expect(bz).toBeCloseTo(5201382.11, 8);
  });
});
