import { describe, expect, it } from 'vitest';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { execute } from '@core/commands/registry';
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { siteContextProblem } from '@core/model/siteContext';
import { findCrs } from '@lib/crs/epsgTable';
import { gridFactors, wgs84ToCrs } from '@lib/crs/transform';
import { expectPure } from '../../helpers/expectNoOp';

const SITE = { latitudeDeg: 48.2, longitudeDeg: 16.37, dateTime: '2026-06-21T14:30:00+02:00' };
const MOVED = { ...SITE, latitudeDeg: 48.25, longitudeDeg: 16.45, northAngleDeg: 10 };
const utm33 = findCrs(32633)!;
const metres = (): CadDocument => ({ ...createEmptyDocument(), units: 'm' });
const withCrs = (params: Record<string, unknown> = {}): CadDocument =>
  execute(execute(metres(), 'set_site_context', SITE).document, 'set_site_crs', { epsg: 32633, ...params }).document;
type Warned = { data?: { warnings: { code: string; distanceM: number | null }[] } };

describe('set_site_crs records its sources', () => {
  it('site-sourced origin and default rotation', () => {
    const crs = withCrs().siteContext?.crs;
    expect(crs?.originSource).toBe('site');
    expect(crs?.gridRotationSource).toBe('default');
  });
  it('explicit origin and rotation', () => {
    const crs = withCrs({ origin: { easting: 600000, northing: 5340000 }, gridRotationDeg: 3 }).siteContext?.crs;
    expect(crs?.originSource).toBe('explicit');
    expect(crs?.gridRotationSource).toBe('explicit');
  });
  it('load validation accepts a CRS without the source fields and rejects bad ones', () => {
    const doc = withCrs();
    const { originSource: _a, gridRotationSource: _b, ...legacy } = doc.siteContext!.crs!;
    expect(siteContextProblem({ ...doc.siteContext, crs: legacy })).toBeNull();
    expect(siteContextProblem({ ...doc.siteContext, crs: { ...legacy, originSource: 'x' } })).toContain('originSource');
    expect(siteContextProblem({ ...doc.siteContext, crs: { ...legacy, gridRotationSource: 'x' } })).toContain('gridRotationSource');
  });
});

describe('set_site_context with a site CRS', () => {
  it('re-projects a site-sourced origin and the default rotation, and says so', () => {
    const doc = withCrs();
    const result = execute(doc, 'set_site_context', MOVED);
    const crs = result.document.siteContext?.crs;
    const expected = wgs84ToCrs(utm33, [MOVED.longitudeDeg, MOVED.latitudeDeg, 0]);
    expect(crs?.originGrid[0]).toBeCloseTo(expected[0], 6);
    expect(crs?.originGrid[1]).toBeCloseTo(expected[1], 6);
    expect(crs?.gridRotationDeg).toBeCloseTo(10 - gridFactors(utm33, MOVED.longitudeDeg, MOVED.latitudeDeg).convergenceDeg, 6);
    expect(crs?.originSource).toBe('site');
    expect(result.summary).toContain('CRS origin re-projected');
    expect((result as Warned).data?.warnings).toEqual([]);
    expectPure(doc, () => execute(doc, 'set_site_context', MOVED));
  });

  it('keeps an explicit grid rotation while re-projecting the origin', () => {
    const doc = withCrs({ gridRotationDeg: 5 });
    const result = execute(doc, 'set_site_context', MOVED);
    expect(result.document.siteContext?.crs?.gridRotationDeg).toBe(5);
    expect(result.summary).toContain('explicit grid rotation kept');
  });

  it('round trip: moving the site and back restores the origin', () => {
    const doc = withCrs();
    const back = execute(execute(doc, 'set_site_context', MOVED).document, 'set_site_context', SITE).document;
    expect(back.siteContext?.crs?.originGrid[0]).toBeCloseTo(doc.siteContext!.crs!.originGrid[0], 6);
    expect(back.siteContext?.crs?.originGrid[1]).toBeCloseTo(doc.siteContext!.crs!.originGrid[1], 6);
    expect(back.siteContext?.crs?.gridRotationDeg).toBeCloseTo(doc.siteContext!.crs!.gridRotationDeg, 9);
  });

  it('keeps an explicit origin and warns with the distance', () => {
    const doc = withCrs({ origin: { easting: 600000, northing: 5340000 } });
    const result = execute(doc, 'set_site_context', MOVED);
    const crs = result.document.siteContext?.crs;
    expect(crs?.originGrid).toEqual([600000, 5340000]);
    const projected = wgs84ToCrs(utm33, [MOVED.longitudeDeg, MOVED.latitudeDeg, 0]);
    const distance = Math.hypot(projected[0] - 600000, projected[1] - 5340000);
    const warning = (result as Warned).data?.warnings[0];
    expect(warning?.code).toBe('CRS_SITE_DISAGREES');
    expect(warning?.distanceM).toBeCloseTo(distance, 6);
    expect(result.summary).toContain('CRS_SITE_DISAGREES');
    expect(result.summary).toContain(`${distance.toFixed(3)} m`);
    // the default rotation still follows the north angle
    expect(crs?.gridRotationDeg).toBeCloseTo(10 - gridFactors(utm33, ...(lonLat(600000, 5340000) as [number, number])).convergenceDeg, 6);
  });

  it('a legacy CRS without source fields is treated as explicit', () => {
    const doc = withCrs();
    const { originSource: _a, gridRotationSource: _b, ...legacy } = doc.siteContext!.crs!;
    const legacyDoc: CadDocument = { ...doc, siteContext: { ...doc.siteContext!, crs: legacy } };
    const result = execute(legacyDoc, 'set_site_context', MOVED);
    expect(result.document.siteContext?.crs).toEqual(legacy);
    expect((result as Warned).data?.warnings[0]?.code).toBe('CRS_SITE_DISAGREES');
  });

  it('a site moved outside the CRS area keeps the CRS and warns', () => {
    const doc = withCrs();
    const result = execute(doc, 'set_site_context', { ...SITE, latitudeDeg: -33.9, longitudeDeg: 151.2 });
    expect(result.document.siteContext?.crs?.originGrid).toEqual(doc.siteContext!.crs!.originGrid);
    expect((result as Warned).data?.warnings[0]).toMatchObject({ code: 'CRS_SITE_DISAGREES', distanceM: null });
    expect(result.summary).toContain('outside the area of use');
  });

  it('a north-angle-only change re-derives the default rotation of an explicit origin without CRS_SITE_DISAGREES', () => {
    const doc = withCrs({ origin: { easting: 600000, northing: 5340000 } });
    const result = execute(doc, 'set_site_context', { ...SITE, northAngleDeg: 10 });
    const crs = result.document.siteContext?.crs;
    expect(crs?.originGrid).toEqual([600000, 5340000]);
    expect(crs?.gridRotationDeg).toBeCloseTo(10 - gridFactors(utm33, ...(lonLat(600000, 5340000) as [number, number])).convergenceDeg, 6);
    expect((result as Warned).data?.warnings ?? []).toEqual([]);
    expect(result.summary).not.toContain('CRS_SITE_DISAGREES');
    expect(result.summary).toContain('CRS grid rotation re-derived');

    const explicitRotation = withCrs({ origin: { easting: 600000, northing: 5340000 }, gridRotationDeg: 3 });
    const kept = execute(explicitRotation, 'set_site_context', { ...SITE, northAngleDeg: 10 });
    expect(kept.document.siteContext?.crs).toEqual(explicitRotation.siteContext?.crs);
    expect(kept.summary).not.toContain('CRS');
  });

  it('a date-time-only change keeps the CRS silently', () => {
    const doc = withCrs();
    const result = execute(doc, 'set_site_context', { ...SITE, dateTime: '2026-12-21T10:00:00+01:00' });
    expect(result.document.siteContext?.crs).toEqual(doc.siteContext!.crs);
    expect(result.summary).not.toContain('CRS');
  });

  it('persists the sources through a save / load round trip', () => {
    const doc = withCrs();
    const loaded = deserializeDocument(serializeDocument(doc));
    expect(loaded.siteContext?.crs?.originSource).toBe('site');
  });
});

function lonLat(easting: number, northing: number): number[] {
  const at = execute(withCrs({ origin: { easting, northing } }), 'convert_coordinates', {
    from: 'model',
    to: 'geographic',
    points: [[0, 0, 0]],
  });
  return (at as unknown as { data: { points: number[][] } }).data.points[0]!;
}

describe('set_site_context with a hostile stored CRS origin', () => {
  it('keeps the stored rotation when the default rotation cannot be derived, so the output reloads', () => {
    const doc = withCrs({ origin: { easting: 600000, northing: 5340000 } });
    const crs = doc.siteContext!.crs!;
    const hostile: CadDocument = {
      ...doc,
      siteContext: { ...doc.siteContext!, crs: { ...crs, originGrid: [1e308, 0], gridRotationSource: 'default' } },
    };
    const result = execute(hostile, 'set_site_context', { ...SITE, northAngleDeg: 20 });
    const rotation = result.document.siteContext?.crs?.gridRotationDeg;
    expect(Number.isFinite(rotation)).toBe(true);
    expect(() => deserializeDocument(serializeDocument(result.document))).not.toThrow();
  });
});
