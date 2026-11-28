/** Geodetic datums of the bundled EPSG subset and their shift to WGS 84 (EPSG coordinate operation code, Helmert parameters, accuracy). */

import { AIRY_1830, BESSEL_1841, type Ellipsoid, GRS80, INTERNATIONAL_1924, WGS84 } from './ellipsoid';
import type { HelmertParams } from './geodesy';

interface DatumShift {
  /** EPSG coordinate operation code the parameters come from. */
  readonly operationCode: number;
  /** Operation accuracy, metres, as EPSG states it. */
  readonly accuracyM: number;
  /** Null = the datum is treated as equal to WGS 84 (zero-parameter operation). */
  readonly helmert: HelmertParams | null;
}

export interface Datum {
  readonly name: string;
  readonly ellipsoid: Ellipsoid;
  /** Null for WGS 84 itself. */
  readonly shift: DatumShift | null;
}

const MICRORADIAN_TO_ARCSEC = 206264.806247096e-6;

const equalToWgs84 = (operationCode: number): DatumShift => ({ operationCode, accuracyM: 1, helmert: null });

export const DATUM_WGS84: Datum = { name: 'World Geodetic System 1984', ellipsoid: WGS84, shift: null };
export const DATUM_ETRS89: Datum = { name: 'European Terrestrial Reference System 1989', ellipsoid: GRS80, shift: equalToWgs84(1149) };
export const DATUM_RGF93: Datum = { name: 'Reseau Geodesique Francais 1993 v1', ellipsoid: GRS80, shift: equalToWgs84(1671) };
export const DATUM_NZGD2000: Datum = { name: 'New Zealand Geodetic Datum 2000', ellipsoid: GRS80, shift: equalToWgs84(1565) };
export const DATUM_SWEREF99: Datum = { name: 'SWEREF99', ellipsoid: GRS80, shift: equalToWgs84(1879) };

export const DATUM_OSGB36: Datum = {
  name: 'Ordnance Survey of Great Britain 1936',
  ellipsoid: AIRY_1830,
  shift: {
    operationCode: 1314,
    accuracyM: 2,
    helmert: {
      methodCode: 9606,
      convention: 'position_vector',
      tx: 446.448,
      ty: -125.157,
      tz: 542.06,
      rxArcsec: 0.15,
      ryArcsec: 0.247,
      rzArcsec: 0.842,
      ppm: -20.489,
    },
  },
};

export const DATUM_AMERSFOORT: Datum = {
  name: 'Amersfoort',
  ellipsoid: BESSEL_1841,
  shift: {
    operationCode: 4833,
    accuracyM: 1,
    helmert: {
      methodCode: 9607,
      convention: 'coordinate_frame',
      tx: 565.4171,
      ty: 50.3319,
      tz: 465.5524,
      rxArcsec: 1.9342 * MICRORADIAN_TO_ARCSEC,
      ryArcsec: -1.6677 * MICRORADIAN_TO_ARCSEC,
      rzArcsec: 9.1019 * MICRORADIAN_TO_ARCSEC,
      ppm: 4.0725,
    },
  },
};

export const DATUM_CH1903_PLUS: Datum = {
  name: 'CH1903+',
  ellipsoid: BESSEL_1841,
  shift: {
    operationCode: 1676,
    accuracyM: 1,
    helmert: {
      methodCode: 9603,
      convention: 'position_vector',
      tx: 674.374,
      ty: 15.056,
      tz: 405.346,
      rxArcsec: 0,
      ryArcsec: 0,
      rzArcsec: 0,
      ppm: 0,
    },
  },
};

export const DATUM_BD72: Datum = {
  name: 'Reseau National Belge 1972',
  ellipsoid: INTERNATIONAL_1924,
  shift: {
    operationCode: 15929,
    accuracyM: 1,
    helmert: {
      methodCode: 9607,
      convention: 'coordinate_frame',
      tx: -106.8686,
      ty: 52.2978,
      tz: -103.7239,
      rxArcsec: -0.3366,
      ryArcsec: 0.457,
      rzArcsec: -1.8422,
      ppm: -1.2747,
    },
  },
};
