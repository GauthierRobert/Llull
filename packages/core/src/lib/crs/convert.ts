/** Point conversion between the model frame, geographic WGS 84 and any bundled CRS (through geographic WGS 84). */

import type { CrsDefinition } from './epsgTable';
import type { Vec3Tuple } from './geodesy';
import type { ModelFrame } from './modelFrame';
import { crsToWgs84, wgs84ToCrs } from './transform';

export type Endpoint =
  | { readonly kind: 'model'; readonly crs: CrsDefinition; readonly frame: ModelFrame }
  | { readonly kind: 'geographic' }
  | { readonly kind: 'epsg'; readonly crs: CrsDefinition };

function toWgs84(endpoint: Endpoint, point: Vec3Tuple): Vec3Tuple {
  switch (endpoint.kind) {
    case 'model':
      return crsToWgs84(endpoint.crs, endpoint.frame.toGrid(point));
    case 'geographic':
      return point;
    case 'epsg':
      return crsToWgs84(endpoint.crs, point);
  }
}

function fromWgs84(endpoint: Endpoint, point: Vec3Tuple): Vec3Tuple {
  switch (endpoint.kind) {
    case 'model':
      return endpoint.frame.fromGrid(wgs84ToCrs(endpoint.crs, point));
    case 'geographic':
      return point;
    case 'epsg':
      return wgs84ToCrs(endpoint.crs, point);
  }
}

/** The point conversion `from` -> `to`; the same CRS on both sides skips the datum round trip. */
export function converter(from: Endpoint, to: Endpoint): (point: Vec3Tuple) => Vec3Tuple {
  if (from.kind === 'epsg' && to.kind === 'epsg' && from.crs.code === to.crs.code) return (point) => point;
  return (point) => fromWgs84(to, toWgs84(from, point));
}

/** Worst-case accuracy of the datum shifts a conversion passes through, metres (0 when both ends are WGS 84). */
export function conversionAccuracyM(from: Endpoint, to: Endpoint): number {
  const crsOf = (endpoint: Endpoint): CrsDefinition | null => (endpoint.kind === 'geographic' ? null : endpoint.crs);
  const a = crsOf(from);
  const b = crsOf(to);
  if (a !== null && b !== null && a.code === b.code) return 0;
  return Math.max(a?.datum.shift?.accuracyM ?? 0, b?.datum.shift?.accuracyM ?? 0);
}
