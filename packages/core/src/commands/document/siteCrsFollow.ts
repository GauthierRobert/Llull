/**
 * How a site CRS follows a change of the site (`set_site_context`): a site-sourced origin and a default grid rotation are re-derived, an explicit origin is kept.
 * @invariant explicit origin / explicit rotation (and documents without the source fields) are never rewritten
 * @invariant a re-projected origin must stay inside the CRS area of use, else the CRS is kept and the disagreement is reported
 * @invariant CRS_SITE_DISAGREES only when latitude / longitude changed: a north-angle-only change re-derives a default rotation, never warns
 */

import { findCrs, inAreaOfUse } from '../../lib/crs/epsgTable';
import { defaultGridRotation, type SiteCrs } from '../../lib/crs/modelFrame';
import { crsToWgs84, wgs84ToCrs } from '../../lib/crs/transform';
import type { SiteContext } from '../../model/siteContext';

export interface SiteCrsWarning {
  readonly code: 'CRS_SITE_DISAGREES';
  readonly message: string;
  readonly distanceM: number | null;
}

export interface SiteCrsFollow {
  readonly crs: SiteCrs;
  /** One sentence for the summary; empty when nothing changed. */
  readonly note: string;
  readonly warning?: SiteCrsWarning;
}

/** The default rotation wrapped to (-180, 180]; `fallback` when it is not a finite number (hostile origin). */
const defaultRotation = (
  definition: Parameters<typeof defaultGridRotation>[0],
  origin: readonly [number, number],
  north: number,
  fallback: number,
): number => {
  const wrapped = wrapDegrees(defaultGridRotation(definition, origin, north));
  return Number.isFinite(wrapped) ? wrapped : fallback;
};

export const wrapDegrees = (value: number): number => {
  const wrapped = ((((value + 180) % 360) + 360) % 360) - 180;
  return wrapped === -180 ? 180 : wrapped;
};

/** The CRS of `before` carried over to the site `after` (null when `before` has no CRS). */
export function followSiteChange(before: SiteContext, after: SiteContext): SiteCrsFollow | null {
  const crs = before.crs;
  if (crs === undefined) return null;
  const definition = findCrs(crs.epsg);
  const located = before.latitudeDeg !== after.latitudeDeg || before.longitudeDeg !== after.longitudeDeg;
  if ((!located && before.northAngleDeg === after.northAngleDeg) || definition === undefined || definition.kind === 'geographic')
    return { crs, note: '' };
  const projected = wgs84ToCrs(definition, [after.longitudeDeg, after.latitudeDeg, crs.originHeight]);
  const [longitude, latitude] = crsToWgs84(definition, projected);
  const usable = Number.isFinite(projected[0]) && Number.isFinite(projected[1]) && inAreaOfUse(definition, longitude, latitude);
  const siteSourced = crs.originSource === 'site';
  const rotationFollows = crs.gridRotationSource === 'default';
  if (siteSourced && usable) {
    const originGrid = [projected[0], projected[1]] as const;
    const gridRotationDeg = rotationFollows
      ? defaultRotation(definition, originGrid, after.northAngleDeg, crs.gridRotationDeg)
      : crs.gridRotationDeg;
    return {
      crs: { ...crs, originGrid, gridRotationDeg },
      note:
        ` CRS origin re-projected from the new site to ${originGrid[0].toFixed(3)}, ${originGrid[1].toFixed(3)} (EPSG:${crs.epsg})` +
        `${rotationFollows ? `, grid rotation ${gridRotationDeg.toFixed(6)} deg` : ', explicit grid rotation kept'}.`,
    };
  }
  const gridRotationDeg = rotationFollows
    ? defaultRotation(definition, crs.originGrid, after.northAngleDeg, crs.gridRotationDeg)
    : crs.gridRotationDeg;
  const next: SiteCrs = { ...crs, gridRotationDeg };
  if (!located)
    return {
      crs: next,
      note: rotationFollows ? ` CRS grid rotation re-derived from the new north angle: ${gridRotationDeg.toFixed(6)} deg.` : '',
    };
  const distanceM = usable ? Math.hypot(projected[0] - crs.originGrid[0], projected[1] - crs.originGrid[1]) : null;
  if (distanceM !== null && distanceM < 1e-3) return { crs: next, note: '' };
  const message =
    distanceM === null
      ? `the new site lies outside the area of use of EPSG:${crs.epsg}; the CRS origin was kept and no longer matches the site`
      : `the CRS origin ${siteSourced ? 'was kept' : 'is explicit and was kept'} and now disagrees with the site by ${distanceM.toFixed(3)} m`;
  return {
    crs: next,
    note: ` Warning CRS_SITE_DISAGREES: ${message}; call set_site_crs to re-tie the origin.`,
    warning: { code: 'CRS_SITE_DISAGREES', message, distanceM },
  };
}
