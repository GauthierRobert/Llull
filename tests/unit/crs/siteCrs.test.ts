import { describe, expect, it } from 'vitest';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { siteContextProblem } from '@core/model/siteContext';
import { findCrs } from '@lib/crs/epsgTable';
import { gridFactors, wgs84ToCrs } from '@lib/crs/transform';
import { expectNoOp, expectPure } from '../../helpers/expectNoOp';

// Vienna: inside UTM zone 33N (12 to 18 degrees east), 1.37 degrees east of its central meridian
const SITE = { latitudeDeg: 48.2, longitudeDeg: 16.37, dateTime: '2026-06-21T14:30:00+02:00' };
const metres = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });
const withSite = (extra: Record<string, unknown> = {}, doc: CadDocument = metres()): CadDocument =>
  execute(doc, 'set_site_context', { ...SITE, ...extra }).document;

type Data = { points: number[][]; accuracyM: number; accuracyNote: string; outsideAreaOfUse: { from: number; to: number }; count: number };
const convert = (
  doc: CadDocument,
  from: string,
  to: string,
  points: number[][],
): { data: Data; summary: string; error?: { code: string } } =>
  execute(doc, 'convert_coordinates', { from, to, points }) as unknown as { data: Data; summary: string; error?: { code: string } };

describe('set_site_crs', () => {
  it('projects the site into the CRS and derives the grid rotation from the meridian convergence', () => {
    const doc = withSite();
    const result = execute(doc, 'set_site_crs', { epsg: 32633 });
    expect(result.affected).toEqual([]);
    const crs = result.document.siteContext?.crs;
    expect(crs?.epsg).toBe(32633);
    const expected = wgs84ToCrs(findCrs(32633)!, [SITE.longitudeDeg, SITE.latitudeDeg, 0]);
    expect(crs?.originGrid[0]).toBeCloseTo(expected[0], 6);
    expect(crs?.originGrid[1]).toBeCloseTo(expected[1], 6);
    expect(crs?.scaleMode).toBe('grid');
    expect(result.summary).toContain('EPSG:32633');
    // east of the central meridian in the north grid north is clockwise of true north by about dLon * sin(lat) = 1.021 degrees
    const convergence = gridFactors(findCrs(32633)!, SITE.longitudeDeg, SITE.latitudeDeg).convergenceDeg;
    expect(convergence).toBeGreaterThan(1.0);
    expect(convergence).toBeLessThan(1.04);
    expect(crs?.gridRotationDeg).toBeCloseTo(-convergence, 9);
  });

  it('puts true north along the model +Y axis when the north angle is 0 (numeric convergence check)', () => {
    const doc = execute(withSite(), 'set_site_crs', { epsg: 32633 }).document;
    const south = convert(doc, 'model', 'geographic', [[0, 0, 0]]).data.points[0]!;
    const north = convert(doc, 'model', 'geographic', [[0, 1000, 0]]).data.points[0]!;
    expect(south[0]).toBeCloseTo(SITE.longitudeDeg, 8);
    expect(south[1]).toBeCloseTo(SITE.latitudeDeg, 8);
    // 1 km along +Y stays on the meridian to a millimetre (a 1.02 degree error would be 18 m)
    expect(Math.abs(north[0]! - SITE.longitudeDeg) * 111320 * Math.cos((SITE.latitudeDeg * Math.PI) / 180)).toBeLessThan(0.005);
    expect(north[1]! - SITE.latitudeDeg).toBeCloseTo(1000 / 111250, 4);
  });

  it('applies the north angle: a model whose true north is -X gets +90 degrees added', () => {
    const doc = execute(withSite({ northAngleDeg: 90 }), 'set_site_crs', { epsg: 32633 }).document;
    const convergence = gridFactors(findCrs(32633)!, SITE.longitudeDeg, SITE.latitudeDeg).convergenceDeg;
    expect(doc.siteContext?.crs?.gridRotationDeg).toBeCloseTo(90 - convergence, 9);
    const west = convert(doc, 'model', 'geographic', [[-1000, 0, 0]]).data.points[0]!;
    expect(Math.abs(west[0]! - SITE.longitudeDeg)).toBeLessThan(1e-6);
    expect(west[1]! - SITE.latitudeDeg).toBeGreaterThan(0.008);
  });

  it('takes an explicit origin, rotation, height and ground scale', () => {
    const doc = execute(withSite(), 'set_site_crs', {
      epsg: 32633,
      origin: { easting: 500000, northing: 5300000, height: 171.5 },
      gridRotationDeg: 0,
      scaleMode: 'ground',
    }).document;
    expect(doc.siteContext?.crs).toEqual({
      epsg: 32633,
      originGrid: [500000, 5300000],
      originHeight: 171.5,
      gridRotationDeg: 0,
      scaleMode: 'ground',
      originSource: 'explicit',
      gridRotationSource: 'explicit',
    });
    const [grid] = convert(doc, 'model', 'epsg:32633', [[1000, 2000, 10]]).data.points;
    // UTM at the central meridian has a point scale factor of 0.9996, so 1000 m of ground is 999.6 m of grid
    expect(grid![0]).toBeCloseTo(500000 + 999.6 * (1 + 1e-6), 1);
    expect(grid![2]).toBeCloseTo(181.5, 9);
    const back = convert(doc, 'epsg:32633', 'model', [grid!]).data.points[0]!;
    expect(back[0]).toBeCloseTo(1000, 6);
    expect(back[1]).toBeCloseTo(2000, 6);
    expect(back[2]).toBeCloseTo(10, 9);
  });

  it('reads the site ground elevation (document units) as the default origin height', () => {
    const doc = execute(withSite({ groundElevation: 1700 }, { ...createEmptyDocument(), units: 'mm' }), 'set_site_crs', {
      epsg: 32633,
    }).document;
    expect(doc.siteContext?.crs?.originHeight).toBeCloseTo(1.7, 9);
  });

  it('keeps the site CRS when set_site_context runs again, and clear_site_crs removes it', () => {
    const georeferenced = execute(withSite(), 'set_site_crs', { epsg: 32633 }).document;
    const moved = execute(georeferenced, 'set_site_context', { ...SITE, dateTime: '2026-12-21T10:00:00+01:00' }).document;
    expect(moved.siteContext?.crs).toEqual(georeferenced.siteContext?.crs);
    const cleared = execute(georeferenced, 'clear_site_crs', {});
    expect(cleared.document.siteContext?.crs).toBeUndefined();
    expect(cleared.document.siteContext?.latitudeDeg).toBe(SITE.latitudeDeg);
    expect(cleared.summary).toContain('32633');
    expectNoOp(execute(cleared.document, 'clear_site_crs', {}), cleared.document, 'No site CRS');
  });

  it('survives save / load and rejects a corrupted site CRS on load', () => {
    const doc = execute(withSite(), 'set_site_crs', { epsg: 2154, origin: { easting: 650000, northing: 6860000 } }).document;
    expect(deserializeDocument(serializeDocument(doc)).siteContext?.crs).toEqual(doc.siteContext?.crs);
    const crs = doc.siteContext!.crs!;
    for (const bad of [
      { ...crs, epsg: 1 },
      { ...crs, originGrid: [1] },
      { ...crs, originHeight: 'x' },
      { ...crs, gridRotationDeg: 400 },
      { ...crs, scaleMode: 'both' },
      'crs',
    ]) {
      expect(siteContextProblem({ ...doc.siteContext, crs: bad })).toContain('siteContext.crs');
    }
    expect(siteContextProblem(doc.siteContext)).toBeNull();
  });

  describe('failures', () => {
    const codeOf = (result: unknown): string | undefined => (result as { error?: { code: string } }).error?.code;
    it('CRS_UNKNOWN for a code outside the bundled subset', () => {
      const doc = withSite();
      const result = execute(doc, 'set_site_crs', { epsg: 99999 });
      expectNoOp(result, doc, 'CRS_UNKNOWN');
      expect(codeOf(result)).toBe('CRS_UNKNOWN');
    });
    it('CRS_NO_SITE without a site context', () => {
      const doc = createEmptyDocument();
      const result = execute(doc, 'set_site_crs', { epsg: 32633, origin: { easting: 500000, northing: 5300000 } });
      expectNoOp(result, doc, 'CRS_NO_SITE');
      expect(codeOf(result)).toBe('CRS_NO_SITE');
    });
    it('CRS_OUT_OF_AREA for a site or an origin outside the area of use', () => {
      const doc = withSite();
      const site = execute(doc, 'set_site_crs', { epsg: 2154 });
      expectNoOp(site, doc, 'CRS_OUT_OF_AREA');
      expect(codeOf(site)).toBe('CRS_OUT_OF_AREA');
      const origin = execute(doc, 'set_site_crs', { epsg: 32633, origin: { easting: 1e12, northing: 5e6 } });
      expect(codeOf(origin)).toBe('CRS_OUT_OF_AREA');
      expect(codeOf(execute(doc, 'set_site_crs', { epsg: 32731 }))).toBe('CRS_OUT_OF_AREA');
    });
    it('CRS_NOT_PROJECTED for a geographic CRS', () => {
      const doc = withSite();
      const result = execute(doc, 'set_site_crs', { epsg: 4326 });
      expectNoOp(result, doc, 'geographic');
      expect(codeOf(result)).toBe('CRS_NOT_PROJECTED');
    });
    it('rejects a non-integer code through the schema', () => {
      const doc = withSite();
      expectNoOp(execute(doc, 'set_site_crs', { epsg: 32633.5 }), doc);
    });
  });

  it('is pure', () => {
    const doc = execute(withSite(), 'set_site_crs', { epsg: 32633 }).document;
    expectPure(doc, () => {
      execute(doc, 'set_site_crs', { epsg: 2154 });
      execute(doc, 'set_site_crs', { epsg: 32633, scaleMode: 'ground' });
      execute(doc, 'clear_site_crs', {});
      execute(doc, 'list_crs', {});
      execute(doc, 'convert_coordinates', { from: 'model', to: 'geographic', points: [[1, 2]] });
    });
  });
});

describe('list_crs', () => {
  const list = (
    params: Record<string, unknown>,
  ): { data: { total: number; count: number; crs: { epsg: number; name: string; datumShift: unknown; areaOfUse: unknown }[] } } =>
    execute(createEmptyDocument(), 'list_crs', params) as never;
  it('lists the bundled subset with areas and datum shifts', () => {
    const all = list({ limit: 500 }).data;
    expect(all.total).toBe(3 + 120 + 11 + 9);
    const bng = list({ query: '27700' }).data.crs[0]!;
    expect(bng).toMatchObject({ epsg: 27700, datumShift: { operationCode: 1314, accuracyM: 2, method: 'position vector' } });
    expect(list({ query: 'UTM zone 31N' }).data.crs.map((c) => c.epsg)).toEqual([32631, 25831]);
    expect(list({ query: 'lambert' }).data.count).toBeGreaterThanOrEqual(4);
    expect(list({ query: 'WGS 84' }).data.crs.find((c) => c.epsg === 4326)?.datumShift).toBeNull();
  });
  it('limits and reports no match', () => {
    const limited = execute(createEmptyDocument(), 'list_crs', { limit: 3 });
    expect((limited.data as { count: number }).count).toBe(3);
    expect(limited.summary).toContain('raise limit');
    expect(list({ query: 'no-such-crs' }).data.total).toBe(0);
  });
});

describe('convert_coordinates', () => {
  const doc = createEmptyDocument();
  it('converts geographic WGS 84 to UTM and back (GN 7-2 style check on a known position)', () => {
    // Greenwich-ish check: lon 3 deg is the central meridian of zone 31, so easting = 500000 and northing = k0 * meridian arc
    const [grid] = convert(doc, 'geographic', 'epsg:32631', [[3, 45]]).data.points;
    expect(grid![0]).toBeCloseTo(500000, 6);
    expect(grid![1]).toBeCloseTo(4982950.4, 1);
    const [back] = convert(doc, 'epsg:32631', 'geographic', [grid!]).data.points;
    expect(back![0]).toBeCloseTo(3, 10);
    expect(back![1]).toBeCloseTo(45, 10);
  });
  it('reports the datum-shift accuracy and the points outside the area of use', () => {
    const result = convert(doc, 'geographic', 'epsg:27700', [
      [-1.5, 52.5],
      [10, 40],
    ]);
    expect(result.data.accuracyM).toBe(2);
    expect(result.data.outsideAreaOfUse).toEqual({ from: 0, to: 1 });
    expect(result.data.accuracyNote).toContain('outside the area of use');
    expect(convert(doc, 'epsg:4326', 'geographic', [[1, 2]]).data.accuracyM).toBe(0);
    expect(convert(doc, 'epsg:32631', 'epsg:32631', [[500000, 4000000]]).data.points).toEqual([[500000, 4000000, 0]]);
  });
  it('chains two projected CRSs through WGS 84 and accepts 3D points', () => {
    const [lambert] = convert(doc, 'epsg:32631', 'epsg:2154', [[500000, 5400000, 12]]).data.points;
    const [utm] = convert(doc, 'epsg:2154', 'epsg:32631', [lambert!]).data.points;
    expect(utm![0]).toBeCloseTo(500000, 5);
    expect(utm![1]).toBeCloseTo(5400000, 5);
    expect(utm![2]).toBeCloseTo(12, 9);
  });
  it('handles geographic EPSG codes as [longitude, latitude]', () => {
    const [point] = convert(doc, 'epsg:4258', 'epsg:4326', [[8, 50, 30]]).data.points;
    expect(point).toEqual([8, 50, 30]);
  });
  it('refuses model coordinates without a site CRS (CRS_NOT_SET), unknown codes and bad points', () => {
    const notSet = convert(doc, 'model', 'geographic', [[0, 0]]);
    expect(notSet.error?.code).toBe('CRS_NOT_SET');
    expect(convert(doc, 'geographic', 'model', [[0, 0]]).error?.code).toBe('CRS_NOT_SET');
    expect(convert(doc, 'epsg:1', 'geographic', [[0, 0]]).error?.code).toBe('CRS_UNKNOWN');
    expect(convert(doc, 'geographic', 'epsg:1', [[0, 0]]).error?.code).toBe('CRS_UNKNOWN');
    expect(convert(doc, 'geographic', 'epsg:32631', [[0, 95]]).error?.code).toBe('CRS_POINT_INVALID');
    expect(convert(doc, 'geographic', 'epsg:32631', [[200, 0]]).error?.code).toBe('CRS_POINT_INVALID');
    expect(convert(doc, 'epsg:32631', 'geographic', [[1e300, 0]]).error?.code).toBe('CRS_POINT_INVALID');
  });
  it('rejects malformed endpoints and oversized point lists through the schema', () => {
    for (const bad of [
      { from: 'utm', to: 'geographic', points: [[0, 0]] },
      { from: 'model', to: 'geographic', points: [] },
      { from: 'geographic', to: 'epsg:32631', points: [[1]] },
      { from: 'geographic', to: 'epsg:32631', points: Array.from({ length: 100001 }, () => [0, 0]) },
    ]) {
      expectNoOp(execute(doc, 'convert_coordinates', bad), doc);
    }
  });
  it('converts 100000 points in one call', () => {
    const points = Array.from({ length: 100000 }, (_, i) => [3 + (i % 100) * 1e-3, 45 + Math.floor(i / 100) * 1e-4]);
    const result = convert(doc, 'geographic', 'epsg:32631', points);
    expect(result.data.count).toBe(100000);
    expect(result.data.outsideAreaOfUse).toEqual({ from: 0, to: 0 });
  });
});
