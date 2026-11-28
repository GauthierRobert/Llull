import { describe, expect, it } from 'vitest';
import reference from '../../fixtures/crs/crs_reference.json';
import { findCrs, type CrsDefinition } from '@lib/crs/epsgTable';
import { makeEllipsoid, type Ellipsoid } from '@lib/crs/ellipsoid';
import { createProjection, type ProjectionSpec } from '@lib/crs/projection';
import { DEG } from '@lib/crs/projectionTypes';
import { crsToWgs84, wgs84ToCrs } from '@lib/crs/transform';
import type { Vec3Tuple } from '@lib/crs/geodesy';

/** Metres between two geographic positions given in degrees (small offsets), plus the height difference. */
function groundDistance(a: readonly number[], b: readonly number[]): number {
  const lat = ((a[1] as number) * Math.PI) / 180;
  const dLon = ((a[0] as number) - (b[0] as number)) * Math.cos(lat);
  const dLat = (a[1] as number) - (b[1] as number);
  return Math.hypot(dLon, dLat, 0) * 111319.49079327357 + Math.abs((a[2] ?? 0) - (b[2] ?? 0));
}

const asTriple = (p: readonly number[]): Vec3Tuple => [p[0] as number, p[1] as number, p[2] ?? 0];

describe('pyproj reference fixture (generate_crs_reference.py, pyproj 3.7.1)', () => {
  it('pins the generator version', () => {
    expect(reference.pyproj).toBe('3.7.1');
    expect(reference.crs.length).toBeGreaterThanOrEqual(30);
  });

  describe.each(reference.crs)('EPSG:$epsg $name', (entry) => {
    const crs = findCrs(entry.epsg) as CrsDefinition;
    it('is bundled and its datum operation matches the registry', () => {
      expect(crs).toBeDefined();
      if (entry.operation !== null) expect(crs.datum.shift?.operationCode).toBe(entry.operation);
    });
    // A datum shift is only defined to the operation accuracy (1 to 2 m here); against pyproj, which uses the same Helmert parameters, llull
    // agrees to about a millimetre. PROJ inverts a Helmert with the transposed rotation matrix (and drops the height the shift leaves off the
    // ellipsoid), llull inverts the forward formula exactly so that round trips close: at most 3 mm apart in that direction.
    const shifted = crs.datum.shift?.helmert != null;
    it('WGS 84 -> CRS agrees with pyproj (1 mm same datum, 3 mm across a Helmert inverse)', () => {
      const tolerance = shifted ? 3e-3 : 1e-3;
      for (const point of entry.points) {
        const grid = wgs84ToCrs(crs, asTriple(point.lonlat));
        if (crs.kind === 'geographic') expect(groundDistance(grid, point.grid)).toBeLessThan(tolerance);
        else {
          expect(Math.abs(grid[0] - (point.grid[0] as number))).toBeLessThan(tolerance);
          expect(Math.abs(grid[1] - (point.grid[1] as number))).toBeLessThan(tolerance);
          expect(Math.abs(grid[2] - (point.grid[2] as number))).toBeLessThan(1e-9);
        }
      }
    });
    it('CRS -> WGS 84 agrees with pyproj (1 mm: exact position same datum, the operation forward formula otherwise)', () => {
      for (const point of entry.points) {
        const lonlat = crsToWgs84(crs, asTriple(point.grid));
        if (shifted) expect(groundDistance(lonlat, [...point.lonlatFromGrid, point.lonlat[2] as number])).toBeLessThan(1e-3);
        else expect(groundDistance(lonlat, point.lonlat)).toBeLessThan(1e-3);
        expect(lonlat[2]).toBeCloseTo(point.lonlat[2] as number, 9);
      }
    });
    it('round trips close within 1e-6 m in both directions', () => {
      for (const point of entry.points) {
        const back = crsToWgs84(crs, wgs84ToCrs(crs, asTriple(point.lonlat)));
        expect(groundDistance(back, point.lonlat)).toBeLessThan(1e-6);
        const grid = asTriple(point.grid);
        const again = wgs84ToCrs(crs, crsToWgs84(crs, grid));
        if (crs.kind === 'projected') expect(Math.hypot(again[0] - grid[0], again[1] - grid[1])).toBeLessThan(1e-6);
      }
    });
  });
});

const WORLD = {
  clrk66: makeEllipsoid('Clarke 1866', 6378206.4, 294.9786982138982),
  GRS80: makeEllipsoid('GRS 1980', 6378137, 298.257222101),
  airy: makeEllipsoid('Airy 1830', 6377563.396, 299.3249646),
  bessel: makeEllipsoid('Bessel 1841', 6377397.155, 299.1528128),
  WGS84: makeEllipsoid('WGS 84', 6378137, 298.257223563),
};

const METHOD_CASES: Record<string, { ellipsoid: Ellipsoid; spec: ProjectionSpec }> = {
  lcc_1sp_clarke1866: {
    ellipsoid: WORLD.clrk66,
    spec: {
      method: 'lambert_conic_1sp',
      methodCode: 9801,
      latitudeOriginDeg: 40,
      longitudeOriginDeg: -100,
      scale: 0.9999,
      falseEasting: 500000,
      falseNorthing: -1000,
    },
  },
  lcc_2sp_southern_grs80: {
    ellipsoid: WORLD.GRS80,
    spec: {
      method: 'lambert_conic_2sp',
      methodCode: 9802,
      latitudeOriginDeg: -25,
      longitudeOriginDeg: 135,
      parallelsDeg: [-20, -30],
      falseEasting: 1000000,
      falseNorthing: 2000000,
    },
  },
  tmerc_airy_far: {
    ellipsoid: WORLD.airy,
    spec: {
      method: 'transverse_mercator',
      methodCode: 9807,
      latitudeOriginDeg: 49,
      longitudeOriginDeg: -2,
      scale: 0.9996012717,
      falseEasting: 400000,
      falseNorthing: -100000,
    },
  },
  tmerc_grs80_southern: {
    ellipsoid: WORLD.GRS80,
    spec: {
      method: 'transverse_mercator',
      methodCode: 9807,
      latitudeOriginDeg: -10,
      longitudeOriginDeg: 170,
      scale: 0.9996,
      falseEasting: 1600000,
      falseNorthing: 10000000,
    },
  },
  sterea_bessel_far: {
    ellipsoid: WORLD.bessel,
    spec: {
      method: 'oblique_stereographic',
      methodCode: 9809,
      latitudeOriginDeg: 52.15616055555555,
      longitudeOriginDeg: 5.387638888888889,
      scale: 0.9999079,
      falseEasting: 155000,
      falseNorthing: 463000,
    },
  },
  somerc_bessel_far: {
    ellipsoid: WORLD.bessel,
    spec: {
      method: 'swiss_oblique_mercator',
      methodCode: 9815,
      latitudeOriginDeg: 46.95240555555556,
      longitudeOriginDeg: 7.439583333333333,
      scale: 1,
      falseEasting: 2600000,
      falseNorthing: 1200000,
    },
  },
  laea_grs80_equatorial: {
    ellipsoid: WORLD.GRS80,
    spec: {
      method: 'lambert_azimuthal_equal_area',
      methodCode: 9820,
      latitudeOriginDeg: 0,
      longitudeOriginDeg: 20,
      falseEasting: 0,
      falseNorthing: 0,
    },
  },
  laea_grs80_southern: {
    ellipsoid: WORLD.GRS80,
    spec: {
      method: 'lambert_azimuthal_equal_area',
      methodCode: 9820,
      latitudeOriginDeg: -30,
      longitudeOriginDeg: -60,
      falseEasting: 1000,
      falseNorthing: -2000,
    },
  },
  merc_pseudo: {
    ellipsoid: WORLD.WGS84,
    spec: { method: 'pseudo_mercator', methodCode: 1024, latitudeOriginDeg: 0, longitudeOriginDeg: 0, falseEasting: 0, falseNorthing: 0 },
  },
};

describe('projection methods against pyproj on bare ellipsoids', () => {
  it.each(reference.methods)('$id', (entry) => {
    const { ellipsoid, spec } = METHOD_CASES[entry.id] as { ellipsoid: Ellipsoid; spec: ProjectionSpec };
    const projection = createProjection(ellipsoid, spec);
    for (const point of entry.points) {
      const [lon, lat] = point.lonlat as [number, number];
      const [e, n] = projection.forward(lon * DEG, lat * DEG);
      expect(Math.abs(e - (point.grid[0] as number))).toBeLessThan(1e-3);
      expect(Math.abs(n - (point.grid[1] as number))).toBeLessThan(1e-3);
      const [lon2, lat2] = projection.inverse(point.grid[0] as number, point.grid[1] as number);
      expect(groundDistance([lon2 / DEG, lat2 / DEG], [lon, lat])).toBeLessThan(1e-3);
      const [lon3, lat3] = projection.inverse(e, n);
      expect(groundDistance([lon3 / DEG, lat3 / DEG], [lon, lat])).toBeLessThan(1e-6);
    }
  });
});
