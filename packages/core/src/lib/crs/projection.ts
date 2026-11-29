/** Projection method specs of the EPSG table (degrees, metres) and the factory that builds the runtime `Projection`. */

import type { Ellipsoid } from './ellipsoid';
import { DEG, type Projection } from './projectionTypes';
import { lambertAzimuthalEqualArea } from './lambertAzimuthalEqualArea';
import { lambertConic } from './lambertConic';
import { obliqueStereographic } from './obliqueStereographic';
import { pseudoMercator } from './pseudoMercator';
import { swissObliqueMercator } from './swissObliqueMercator';
import { transverseMercator } from './transverseMercator';

type ProjectionMethodName =
  | 'transverse_mercator'
  | 'lambert_conic_1sp'
  | 'lambert_conic_2sp'
  | 'lambert_conic_2sp_belgium'
  | 'oblique_stereographic'
  | 'swiss_oblique_mercator'
  | 'lambert_azimuthal_equal_area'
  | 'pseudo_mercator';

export interface ProjectionSpec {
  readonly method: ProjectionMethodName;
  /** EPSG coordinate operation method code. */
  readonly methodCode: number;
  /** Latitude of natural origin / false origin / projection centre, degrees. */
  readonly latitudeOriginDeg: number;
  readonly longitudeOriginDeg: number;
  /** Scale factor at the natural origin (default 1). */
  readonly scale?: number;
  /** Standard parallels of the 2SP methods, degrees. */
  readonly parallelsDeg?: readonly [number, number];
  readonly falseEasting: number;
  readonly falseNorthing: number;
  /** Belgian variant grid rotation, arc-seconds. */
  readonly gridRotationArcsec?: number;
}

export function createProjection(ellipsoid: Ellipsoid, spec: ProjectionSpec): Projection {
  const latitudeOrigin = spec.latitudeOriginDeg * DEG;
  const longitudeOrigin = spec.longitudeOriginDeg * DEG;
  const scale = spec.scale ?? 1;
  const { falseEasting, falseNorthing } = spec;
  const parallels = spec.parallelsDeg === undefined ? undefined : ([spec.parallelsDeg[0] * DEG, spec.parallelsDeg[1] * DEG] as const);
  switch (spec.method) {
    case 'transverse_mercator':
      return transverseMercator(ellipsoid, { latitudeOrigin, longitudeOrigin, scale, falseEasting, falseNorthing });
    case 'lambert_conic_1sp':
    case 'lambert_conic_2sp':
    case 'lambert_conic_2sp_belgium':
      return lambertConic(ellipsoid, {
        latitudeOrigin,
        longitudeOrigin,
        scale,
        ...(parallels === undefined ? {} : { parallels }),
        falseEasting,
        falseNorthing,
        ...(spec.gridRotationArcsec === undefined ? {} : { gridRotation: (spec.gridRotationArcsec * DEG) / 3600 }),
      });
    case 'oblique_stereographic':
      return obliqueStereographic(ellipsoid, { latitudeOrigin, longitudeOrigin, scale, falseEasting, falseNorthing });
    case 'swiss_oblique_mercator':
      return swissObliqueMercator(ellipsoid, { latitudeOrigin, longitudeOrigin, scale, falseEasting, falseNorthing });
    case 'lambert_azimuthal_equal_area':
      return lambertAzimuthalEqualArea(ellipsoid, { latitudeOrigin, longitudeOrigin, falseEasting, falseNorthing });
    case 'pseudo_mercator':
      return pseudoMercator(ellipsoid);
  }
}
