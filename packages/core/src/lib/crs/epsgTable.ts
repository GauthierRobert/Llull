/** Bundled offline subset of the EPSG registry: geographic, UTM, national grids and web Mercator (values from EPSG dataset v12 / PROJ 9.5). */

import {
  DATUM_AMERSFOORT,
  DATUM_BD72,
  DATUM_CH1903_PLUS,
  DATUM_ETRS89,
  DATUM_NZGD2000,
  DATUM_OSGB36,
  DATUM_RGF93,
  DATUM_SWEREF99,
  DATUM_WGS84,
  type Datum,
} from './datums';
import type { ProjectionSpec } from './projection';

/** [west, south, east, north] in degrees (EPSG area of use). */
type AreaOfUse = readonly [number, number, number, number];

export interface CrsDefinition {
  readonly code: number;
  readonly name: string;
  readonly kind: 'geographic' | 'projected';
  readonly datum: Datum;
  /** Absent for geographic CRSs. */
  readonly projection?: ProjectionSpec;
  readonly area: AreaOfUse;
}

const geographic = (code: number, name: string, datum: Datum, area: AreaOfUse): CrsDefinition => ({
  code,
  name,
  kind: 'geographic',
  datum,
  area,
});
const projected = (code: number, name: string, datum: Datum, projection: ProjectionSpec, area: AreaOfUse): CrsDefinition => ({
  code,
  name,
  kind: 'projected',
  datum,
  projection,
  area,
});

function utm(code: number, label: string, datum: Datum, zone: number, south: boolean, area: AreaOfUse): CrsDefinition {
  return projected(
    code,
    `${label} / UTM zone ${zone}${south ? 'S' : 'N'}`,
    datum,
    {
      method: 'transverse_mercator',
      methodCode: 9807,
      latitudeOriginDeg: 0,
      longitudeOriginDeg: -183 + 6 * zone,
      scale: 0.9996,
      falseEasting: 500000,
      falseNorthing: south ? 10000000 : 0,
    },
    area,
  );
}

/** EPSG areas of use of ETRS89 / UTM zones 28N-38N (25828-25838). */
const ETRS89_UTM_AREAS: readonly AreaOfUse[] = [
  [-16.1, 34.93, -11.99, 72.44],
  [-12, 34.91, -6, 74.13],
  [-6, 35.26, 0.01, 80.49],
  [0, 37, 6.01, 82.45],
  [6, 36.53, 12.01, 84.01],
  [12, 34.79, 18.01, 84.01],
  [18, 34.76, 24.01, 84.01],
  [24, 41.24, 30.01, 84.01],
  [30, 42.56, 36.01, 84.01],
  [36, 72.99, 38.01, 79.07],
  [42, 37, 48, 41.65],
];

function buildTable(): readonly CrsDefinition[] {
  const table: CrsDefinition[] = [
    geographic(4326, 'WGS 84', DATUM_WGS84, [-180, -90, 180, 90]),
    geographic(4258, 'ETRS89', DATUM_ETRS89, [-16.1, 33.26, 38.01, 84.73]),
    projected(
      3857,
      'WGS 84 / Pseudo-Mercator',
      DATUM_WGS84,
      { method: 'pseudo_mercator', methodCode: 1024, latitudeOriginDeg: 0, longitudeOriginDeg: 0, falseEasting: 0, falseNorthing: 0 },
      [-180, -85.06, 180, 85.06],
    ),
  ];
  for (let zone = 1; zone <= 60; zone++) {
    const west = -180 + 6 * (zone - 1);
    table.push(utm(32600 + zone, 'WGS 84', DATUM_WGS84, zone, false, [west, 0, west + 6, 84]));
  }
  for (let zone = 1; zone <= 60; zone++) {
    const west = -180 + 6 * (zone - 1);
    table.push(utm(32700 + zone, 'WGS 84', DATUM_WGS84, zone, true, [west, -80, west + 6, 0]));
  }
  ETRS89_UTM_AREAS.forEach((area, index) => table.push(utm(25828 + index, 'ETRS89', DATUM_ETRS89, 28 + index, false, area)));
  table.push(
    projected(
      2154,
      'RGF93 v1 / Lambert-93',
      DATUM_RGF93,
      {
        method: 'lambert_conic_2sp',
        methodCode: 9802,
        latitudeOriginDeg: 46.5,
        longitudeOriginDeg: 3,
        parallelsDeg: [49, 44],
        falseEasting: 700000,
        falseNorthing: 6600000,
      },
      [-9.86, 41.15, 10.38, 51.56],
    ),
    projected(
      3812,
      'ETRS89 / Belgian Lambert 2008',
      DATUM_ETRS89,
      {
        method: 'lambert_conic_2sp',
        methodCode: 9802,
        latitudeOriginDeg: 50.797815,
        longitudeOriginDeg: 4.359215833333333,
        parallelsDeg: [49.833333333333336, 51.166666666666664],
        falseEasting: 649328,
        falseNorthing: 665262,
      },
      [2.5, 49.5, 6.4, 51.51],
    ),
    projected(
      31370,
      'BD72 / Belgian Lambert 72',
      DATUM_BD72,
      {
        method: 'lambert_conic_2sp_belgium',
        methodCode: 9803,
        latitudeOriginDeg: 90,
        longitudeOriginDeg: 4 + 21 / 60 + 24.983 / 3600,
        parallelsDeg: [51.16666723333333, 49.8333339],
        falseEasting: 150000.01256,
        falseNorthing: 5400088.4378,
        gridRotationArcsec: 29.2985,
      },
      [2.5, 49.5, 6.4, 51.51],
    ),
    projected(
      27700,
      'OSGB36 / British National Grid',
      DATUM_OSGB36,
      {
        method: 'transverse_mercator',
        methodCode: 9807,
        latitudeOriginDeg: 49,
        longitudeOriginDeg: -2,
        scale: 0.9996012717,
        falseEasting: 400000,
        falseNorthing: -100000,
      },
      [-9.01, 49.75, 2.01, 61.01],
    ),
    projected(
      28992,
      'Amersfoort / RD New',
      DATUM_AMERSFOORT,
      {
        method: 'oblique_stereographic',
        methodCode: 9809,
        latitudeOriginDeg: 52.15616055555555,
        longitudeOriginDeg: 5.387638888888889,
        scale: 0.9999079,
        falseEasting: 155000,
        falseNorthing: 463000,
      },
      [3.2, 50.75, 7.22, 53.7],
    ),
    projected(
      2056,
      'CH1903+ / LV95',
      DATUM_CH1903_PLUS,
      {
        method: 'swiss_oblique_mercator',
        methodCode: 9815,
        latitudeOriginDeg: 46.95240555555556,
        longitudeOriginDeg: 7.439583333333333,
        scale: 1,
        falseEasting: 2600000,
        falseNorthing: 1200000,
      },
      [5.96, 45.82, 10.49, 47.81],
    ),
    projected(
      3035,
      'ETRS89-extended / LAEA Europe',
      DATUM_ETRS89,
      {
        method: 'lambert_azimuthal_equal_area',
        methodCode: 9820,
        latitudeOriginDeg: 52,
        longitudeOriginDeg: 10,
        falseEasting: 4321000,
        falseNorthing: 3210000,
      },
      [-35.58, 24.6, 44.83, 84.73],
    ),
    projected(
      2193,
      'NZGD2000 / New Zealand Transverse Mercator 2000',
      DATUM_NZGD2000,
      {
        method: 'transverse_mercator',
        methodCode: 9807,
        latitudeOriginDeg: 0,
        longitudeOriginDeg: 173,
        scale: 0.9996,
        falseEasting: 1600000,
        falseNorthing: 10000000,
      },
      [166.37, -47.33, 178.63, -34.1],
    ),
    projected(
      3006,
      'SWEREF99 TM',
      DATUM_SWEREF99,
      {
        method: 'transverse_mercator',
        methodCode: 9807,
        latitudeOriginDeg: 0,
        longitudeOriginDeg: 15,
        scale: 0.9996,
        falseEasting: 500000,
        falseNorthing: 0,
      },
      [10.03, 54.96, 24.17, 69.07],
    ),
  );
  return table;
}

const TABLE: readonly CrsDefinition[] = buildTable();
const BY_CODE: ReadonlyMap<number, CrsDefinition> = new Map(TABLE.map((crs) => [crs.code, crs]));

/** Every bundled CRS, in registry order. */
export function allCrs(): readonly CrsDefinition[] {
  return TABLE;
}

/** The bundled CRS with that EPSG code, or undefined. */
export function findCrs(code: number): CrsDefinition | undefined {
  return BY_CODE.get(code);
}

/** True when [longitude, latitude] (degrees) lies inside the area of use of `crs`. */
export function inAreaOfUse(crs: CrsDefinition, longitudeDeg: number, latitudeDeg: number): boolean {
  const [west, south, east, north] = crs.area;
  return longitudeDeg >= west && longitudeDeg <= east && latitudeDeg >= south && latitudeDeg <= north;
}
