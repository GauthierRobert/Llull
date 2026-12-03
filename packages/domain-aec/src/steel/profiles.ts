/**
 * Steel section catalogue (European standard sections, dimensions in mm) and exact outlines. Masses: catalogue values for hot-rolled I / U
 * sections, computed (ρ = 7850 kg/m³, sharp corners) for hollow sections, angles and cold-formed channels.
 */

import type { Vec2 } from '@core/model/types';
import { circlePolygon } from '@lib/arc';
import { round } from '../shared/numeric';
import { bisect } from '@lib/bisect';
import { LruCache } from '@lib/lruCache';
import { maxOf, minOf } from '@lib/arrayExtrema';

type ProfileShape = 'I' | 'U' | 'C' | 'SHS' | 'RHS' | 'CHS' | 'L' | 'FL' | 'RD';

export interface SteelProfile {
  readonly name: string;
  readonly family: 'IPE' | 'HEA' | 'HEB' | 'UPN' | 'C' | 'SHS' | 'RHS' | 'CHS' | 'L' | 'FL' | 'RD' | 'WI' | 'CAN';
  readonly shape: ProfileShape;
  /** Overall depth (outside diameter for CHS), mm. */
  readonly h: number;
  /** Overall width, mm. */
  readonly b: number;
  /** Web thickness (wall thickness for hollow / cold-formed / angles), mm. */
  readonly tw: number;
  /** Flange thickness (= tw for hollow / cold-formed / angles), mm. */
  readonly tf: number;
  /** Lip length of cold-formed C sections, mm. */
  readonly lip: number;
  /** Mass per metre, kg/m. */
  readonly massPerMetre: number;
  /** Cross-section area, mm². */
  readonly area: number;
  /** Painted (outer) perimeter, mm. */
  readonly perimeter: number;
  /**
   * Tapered built-up sections only (WIT / CONE): the end sections at the member start and end. The fields above are the MEAN section, which gives the exact area / mass / box quantities of a
   * linear taper (area, perimeter and the enclosing rectangle are linear in the depth); geometry is lofted between the end sections and the steel design refuses the member.
   */
  readonly taper?: { readonly start: SteelProfile; readonly end: SteelProfile };
}

const STEEL_DENSITY_KG_PER_MM2_M = 0.00785;

type Row = readonly [string, number, number, number, number, number];

function rolled(family: 'IPE' | 'HEA' | 'HEB' | 'UPN', rows: ReadonlyArray<Row>): SteelProfile[] {
  const shape = family === 'UPN' ? 'U' : 'I';
  return rows.map(([size, h, b, tw, tf, mass]) => ({
    name: `${family}${size}`,
    family,
    shape,
    h,
    b,
    tw,
    tf,
    lip: 0,
    massPerMetre: mass,
    area: mass / STEEL_DENSITY_KG_PER_MM2_M,
    perimeter: 2 * h + 4 * b - 2 * tw,
  }));
}

// prettier-ignore
const IPE = rolled('IPE', [
  ['80', 80, 46, 3.8, 5.2, 6.0], ['100', 100, 55, 4.1, 5.7, 8.1], ['120', 120, 64, 4.4, 6.3, 10.4], ['140', 140, 73, 4.7, 6.9, 12.9],
  ['160', 160, 82, 5.0, 7.4, 15.8], ['180', 180, 91, 5.3, 8.0, 18.8], ['200', 200, 100, 5.6, 8.5, 22.4],
  ['220', 220, 110, 5.9, 9.2, 26.2], ['240', 240, 120, 6.2, 9.8, 30.7], ['270', 270, 135, 6.6, 10.2, 36.1],
  ['300', 300, 150, 7.1, 10.7, 42.2], ['330', 330, 160, 7.5, 11.5, 49.1], ['360', 360, 170, 8.0, 12.7, 57.1],
  ['400', 400, 180, 8.6, 13.5, 66.3], ['450', 450, 190, 9.4, 14.6, 77.6], ['500', 500, 200, 10.2, 16.0, 90.7],
  ['550', 550, 210, 11.1, 17.2, 106], ['600', 600, 220, 12.0, 19.0, 122],
]);

// prettier-ignore
const HEA = rolled('HEA', [
  ['100', 96, 100, 5, 8, 16.7], ['120', 114, 120, 5, 8, 19.9], ['140', 133, 140, 5.5, 8.5, 24.7], ['160', 152, 160, 6, 9, 30.4],
  ['180', 171, 180, 6, 9.5, 35.5], ['200', 190, 200, 6.5, 10, 42.3], ['220', 210, 220, 7, 11, 50.5], ['240', 230, 240, 7.5, 12, 60.3],
  ['260', 250, 260, 7.5, 12.5, 68.2], ['280', 270, 280, 8, 13, 76.4], ['300', 290, 300, 8.5, 14, 88.3], ['320', 310, 300, 9, 15.5, 97.6],
  ['340', 330, 300, 9.5, 16.5, 105], ['360', 350, 300, 10, 17.5, 112], ['400', 390, 300, 11, 19, 125], ['450', 440, 300, 11.5, 21, 140],
  ['500', 490, 300, 12, 23, 155], ['550', 540, 300, 12.5, 24, 166], ['600', 590, 300, 13, 25, 178], ['650', 640, 300, 13.5, 26, 190],
  ['700', 690, 300, 14.5, 27, 204],
]);

// prettier-ignore
const HEB = rolled('HEB', [
  ['100', 100, 100, 6, 10, 20.4], ['120', 120, 120, 6.5, 11, 26.7], ['140', 140, 140, 7, 12, 33.7], ['160', 160, 160, 8, 13, 42.6],
  ['180', 180, 180, 8.5, 14, 51.2], ['200', 200, 200, 9, 15, 61.3], ['220', 220, 220, 9.5, 16, 71.5], ['240', 240, 240, 10, 17, 83.2],
  ['260', 260, 260, 10, 17.5, 93.0], ['280', 280, 280, 10.5, 18, 103], ['300', 300, 300, 11, 19, 117], ['320', 320, 300, 11.5, 20.5, 127],
  ['340', 340, 300, 12, 21.5, 134], ['360', 360, 300, 12.5, 22.5, 142], ['400', 400, 300, 13.5, 24, 155], ['450', 450, 300, 14, 26, 171],
  ['500', 500, 300, 14.5, 28, 187], ['550', 550, 300, 15, 29, 199], ['600', 600, 300, 15.5, 30, 212], ['650', 650, 300, 16, 31, 225],
  ['700', 700, 300, 17, 32, 241],
]);

// prettier-ignore
const UPN = rolled('UPN', [
  ['80', 80, 45, 6, 8, 8.64], ['100', 100, 50, 6, 8.5, 10.6], ['120', 120, 55, 7, 9, 13.4], ['140', 140, 60, 7, 10, 16.0],
  ['160', 160, 65, 7.5, 10.5, 18.8], ['180', 180, 70, 8, 11, 22.0], ['200', 200, 75, 8.5, 11.5, 25.3], ['220', 220, 80, 9, 12.5, 29.4],
  ['240', 240, 85, 9.5, 13, 33.2], ['260', 260, 90, 10, 14, 37.9], ['300', 300, 100, 10, 16, 46.2],
]);

/** Constant-wall-thickness section: `t` is web and flange alike; the mass follows from the area. */
function thin(
  family: 'SHS' | 'RHS' | 'CHS' | 'L' | 'C' | 'FL' | 'RD',
  name: string,
  { h, b, t, lip = 0 }: { h: number; b: number; t: number; lip?: number },
  perimeter: number,
  area: number,
): SteelProfile {
  const massPerMetre = round(area * STEEL_DENSITY_KG_PER_MM2_M, 2);
  return { name, family, shape: family, h, b, tw: t, tf: t, lip, perimeter, area, massPerMetre };
}

// prettier-ignore
const SHS: SteelProfile[] = ([[50, 3], [60, 4], [80, 4], [100, 5], [120, 6], [140, 6], [150, 8], [200, 8], [200, 10], [250, 10], [300, 10]] as const).map(([b, t]) =>
  thin('SHS', `SHS${b}x${t}`, { h: b, b, t }, 4 * b, 4 * t * (b - t)),
);

// prettier-ignore
const RHS: SteelProfile[] = ([[100, 50, 4], [120, 60, 5], [150, 100, 6], [200, 100, 6], [250, 150, 8], [300, 200, 10]] as const).map(([h, b, t]) =>
  thin('RHS', `RHS${h}x${b}x${t}`, { h, b, t }, 2 * (h + b), 2 * t * (h + b - 2 * t)),
);

// prettier-ignore
const CHS: SteelProfile[] = ([[48.3, 3.2], [60.3, 3.2], [76.1, 3.6], [88.9, 4], [114.3, 5], [139.7, 5], [168.3, 6.3], [219.1, 8], [273, 10]] as const).map(([d, t]) =>
  thin('CHS', `CHS${d}x${t}`, { h: d, b: d, t }, Math.PI * d, (Math.PI * (d * d - (d - 2 * t) ** 2)) / 4),
);

// prettier-ignore
const ANGLES: SteelProfile[] = ([[40, 4], [50, 5], [60, 6], [70, 7], [80, 8], [90, 9], [100, 10], [120, 12], [150, 15]] as const).map(([b, t]) =>
  thin('L', `L${b}x${t}`, { h: b, b, t }, 4 * b, t * (2 * b - t)),
);

// prettier-ignore
const COLD_FORMED: SteelProfile[] = ([[150, 65, 15, 2.0], [200, 75, 20, 2.0], [200, 75, 20, 2.5], [250, 75, 20, 2.5], [300, 90, 25, 3.0]] as const).map(([h, b, lip, t]) =>
  thin('C', `C${h}x${b}x${t.toFixed(1)}`, { h, b, t, lip }, 2 * (h + 2 * b + 2 * lip), t * (h + 2 * b + 2 * lip - 4 * t)),
);

/** Flat bars `FL<width>x<thickness>` (stiles, toe plates, stringer flats): depth h = width, b = thickness, mm. */
// prettier-ignore
const FLAT_BARS: SteelProfile[] = ([[30, 5], [40, 5], [50, 5], [50, 6], [60, 6], [70, 10], [80, 8], [100, 5], [100, 8], [100, 10], [120, 10], [150, 10]] as const).map(([w, t]) =>
  thin('FL', `FL${w}x${t}`, { h: w, b: t, t }, 2 * (w + t), w * t),
);

/** Solid round bars `RD<diameter>` (ladder rungs, cage bars), mm. */
const ROUND_BARS: SteelProfile[] = ([10, 12, 16, 20, 25, 30, 40] as const).map((d) =>
  thin('RD', `RD${d}`, { h: d, b: d, t: d / 2 }, Math.PI * d, (Math.PI * d * d) / 4),
);

/** Structural steel density, kg/m³. */
export const STEEL_DENSITY_KG_PER_M3 = 7850;

export const STEEL_PROFILES: ReadonlyArray<SteelProfile> = [
  ...IPE,
  ...HEA,
  ...HEB,
  ...UPN,
  ...COLD_FORMED,
  ...SHS,
  ...RHS,
  ...CHS,
  ...ANGLES,
  ...FLAT_BARS,
  ...ROUND_BARS,
];

/** Lightest catalogue profile accepted by `accept`; the first listed on equal mass. */
export function lightestProfile(accept: (candidate: SteelProfile) => boolean): SteelProfile | undefined {
  return STEEL_PROFILES.filter(accept).reduce<SteelProfile | undefined>(
    (lightest, candidate) => (lightest === undefined || candidate.massPerMetre < lightest.massPerMetre ? candidate : lightest),
    undefined,
  );
}

/** The catalogue key of a designation: whitespace, hyphens and underscores removed, upper case ("IPE 300", "ipe-300", "IPE_300" -> "IPE300"). */
export const normaliseDesignation = (name: string): string => name.replace(/[\s_-]+/g, '').toUpperCase();

const BY_NAME = new Map(STEEL_PROFILES.map((profile) => [normaliseDesignation(profile.name), profile]));

/**
 * Case-, space-, hyphen- and underscore-insensitive lookup ("ipe 300", "IPE-300", "HEA200", "shs100x5").
 * @failure non-string / unknown name -> undefined
 */
export function findProfile(name: unknown): SteelProfile | undefined {
  if (typeof name !== 'string') return undefined;
  return BY_NAME.get(normaliseDesignation(name)) ?? builtUpProfile(name) ?? taperedProfile(name);
}

/** Depth of the enclosing rectangle of a section: the larger end of a tapered one, mm (clash boxes, node tests). */
export const envelopeDepth = (profile: SteelProfile): number =>
  profile.taper === undefined ? profile.h : Math.max(profile.taper.start.h, profile.taper.end.h);
/** Width of the enclosing rectangle, mm. */
export const envelopeWidth = (profile: SteelProfile): number =>
  profile.taper === undefined ? profile.b : Math.max(profile.taper.start.b, profile.taper.end.b);

const trim = (value: number): string => String(Number(value.toFixed(3)));

/**
 * The designation of the part of a tapered member between fractions `from` and `to` (0..1 of its length): the same taper cut to that piece (WIT / CONE with the interpolated end
 * depths / diameters), or the profile's own name when it is not tapered.
 */
export function taperedPieceDesignation(profile: SteelProfile, from: number, to: number): string {
  const { taper } = profile;
  if (taper === undefined) return profile.name;
  const at = (fraction: number): number => taper.start.h + (taper.end.h - taper.start.h) * fraction;
  const [a, z] = [trim(at(from)), trim(at(to))];
  if (a === z)
    return profile.family === 'CAN'
      ? `CAN${a}x${trim(taper.start.tw)}`
      : `WI${a}x${trim(taper.start.b)}x${trim(taper.start.tw)}x${trim(taper.start.tf)}`;
  return profile.family === 'CAN'
    ? `CONE${a}-${z}x${trim(taper.start.tw)}`
    : `WIT${a}-${z}x${trim(taper.start.b)}x${trim(taper.start.tw)}x${trim(taper.start.tf)}`;
}

/** Largest dimension of a built-up section, mm (a limit of the designation parser, not of fabrication). */
const BUILT_UP_MAX_MM = 3000;
const BUILT_UP = /^(WI)(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)$|^(CAN)(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)$/;
const builtUpCache = new LruCache<SteelProfile>(512);

const TAPERED =
  /^(?:(WIT)(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?)|(CONE)(\d+(?:\.\d+)?)-(\d+(?:\.\d+)?)X(\d+(?:\.\d+)?))$/;

/**
 * Tapered built-up sections (S3P-STR-05): `WIT<h1>-<h2>x<b>x<tw>x<tf>` = welded I whose depth varies linearly from h1 at the member start to h2 at its end (flange width, web and flange
 * thickness constant), `CONE<D1>-<D2>x<t>` = a cone / tapered can from outside diameter D1 to D2, wall t (mm). The profile carries the end sections in `taper` and the MEAN section in its own
 * fields: area, mass, perimeter and the enclosing box are linear in the taper, so the mean gives the exact volume, mass, surface and fireproofing quantities. Unknown when an end section is invalid.
 */
function taperedProfile(name: string): SteelProfile | undefined {
  const key = name.replace(/[\s_]+/g, '').toUpperCase();
  const cached = builtUpCache.get(key);
  if (cached !== undefined) return cached;
  const match = TAPERED.exec(key);
  let profile: SteelProfile | null = null;
  if (match !== null && match[1] === 'WIT') {
    const [h1, h2, b, tw, tf] = [match[2], match[3], match[4], match[5], match[6]].map(Number) as [number, number, number, number, number];
    const [start, end] = [builtUpProfile(`WI${h1}x${b}x${tw}x${tf}`), builtUpProfile(`WI${h2}x${b}x${tw}x${tf}`)];
    if (start !== undefined && end !== undefined && h1 !== h2) {
      const area = (start.area + end.area) / 2;
      profile = {
        name: `WIT${h1}-${h2}x${b}x${tw}x${tf}`,
        family: 'WI',
        shape: 'I',
        h: (h1 + h2) / 2,
        b,
        tw,
        tf,
        lip: 0,
        massPerMetre: area * STEEL_DENSITY_KG_PER_MM2_M,
        area,
        perimeter: (start.perimeter + end.perimeter) / 2,
        taper: { start, end },
      };
    }
  } else if (match !== null && match[7] === 'CONE') {
    const [d1, d2, t] = [match[8], match[9], match[10]].map(Number) as [number, number, number];
    const [start, end] = [builtUpProfile(`CAN${d1}x${t}`), builtUpProfile(`CAN${d2}x${t}`)];
    if (start !== undefined && end !== undefined && d1 !== d2) {
      const area = (start.area + end.area) / 2;
      profile = {
        name: `CONE${d1}-${d2}x${t}`,
        family: 'CAN',
        shape: 'CHS',
        h: (d1 + d2) / 2,
        b: (d1 + d2) / 2,
        tw: t,
        tf: t,
        lip: 0,
        massPerMetre: area * STEEL_DENSITY_KG_PER_MM2_M,
        area,
        perimeter: (start.perimeter + end.perimeter) / 2,
        taper: { start, end },
      };
    }
  }
  if (profile !== null) builtUpCache.set(key, profile);
  return profile ?? undefined;
}

/**
 * Built-up (plate) sections designated by their plates (S3P-STR-05): `WI<h>x<b>x<tw>x<tf>` = welded I / H (depth h over the flanges, flange width b, web tw, flange tf, mm) and
 * `CAN<D>x<t>` = a fabricated can (rolled plate tube, outside diameter D, wall t, mm). Constant section along the member (tapered webs and cones are the WIT / CONE designations of `taperedProfile`); sharp corners, no weld metal. Invalid plates (a web taller than the section allows, a web wider than the flange, a wall thicker than the radius) are unknown (undefined).
 */
function builtUpProfile(name: string): SteelProfile | undefined {
  const key = normaliseDesignation(name);
  const cached = builtUpCache.get(key);
  if (cached !== undefined) return cached;
  const match = BUILT_UP.exec(key);
  let profile: SteelProfile | null = null;
  if (match !== null && match[1] === 'WI') {
    const [h, b, tw, tf] = [match[2], match[3], match[4], match[5]].map(Number) as [number, number, number, number];
    const valid = [h, b, tw, tf].every((value) => value > 0 && value <= BUILT_UP_MAX_MM) && h > 2 * tf + 10 && tw < b && 2 * tf < h;
    if (valid) {
      const area = 2 * b * tf + (h - 2 * tf) * tw;
      profile = {
        name: `WI${h}x${b}x${tw}x${tf}`,
        family: 'WI',
        shape: 'I',
        h,
        b,
        tw,
        tf,
        lip: 0,
        massPerMetre: area * STEEL_DENSITY_KG_PER_MM2_M,
        area,
        perimeter: 2 * h + 4 * b - 2 * tw,
      };
    }
  } else if (match !== null && match[6] === 'CAN') {
    const [d, t] = [match[7], match[8]].map(Number) as [number, number];
    if (d > 0 && d <= BUILT_UP_MAX_MM && t > 0 && 2 * t < d) {
      const area = (Math.PI / 4) * (d * d - (d - 2 * t) * (d - 2 * t));
      profile = {
        name: `CAN${d}x${t}`,
        family: 'CAN',
        shape: 'CHS',
        h: d,
        b: d,
        tw: t,
        tf: t,
        lip: 0,
        massPerMetre: area * STEEL_DENSITY_KG_PER_MM2_M,
        area,
        perimeter: Math.PI * d,
      };
    }
  }
  if (profile !== null) builtUpCache.set(key, profile);
  return profile ?? undefined;
}

interface ProfileOutline {
  /** Outer boundary, counter-clockwise, mm, centred on the bounding box; +y = depth (h), +x = width (b). */
  readonly outer: Vec2[];
  readonly holes: Vec2[][];
}

const CIRCLE_SEGMENTS = 20;

function circle(radius: number, clockwise: boolean): Vec2[] {
  const points = circlePolygon([0, 0], radius, CIRCLE_SEGMENTS);
  return clockwise ? points.reverse() : points;
}

function rectangle(width: number, height: number, clockwise = false): Vec2[] {
  const [x, y] = [width / 2, height / 2];
  const points: Vec2[] = [
    [-x, -y],
    [x, -y],
    [x, y],
    [-x, y],
  ];
  return clockwise ? points.reverse() : points;
}

/** Exact section outline (root radii omitted). */
export function profileOutline(profile: SteelProfile): ProfileOutline {
  const { h, b, tw, tf, lip } = profile;
  const [x, y] = [b / 2, h / 2];
  /** Bottom flange and web foot shared by the U and L outlines (web on the left). */
  const footed: Vec2[] = [
    [-x, -y],
    [x, -y],
    [x, -y + tf],
    [-x + tw, -y + tf],
  ];
  switch (profile.shape) {
    case 'I':
      return {
        outer: [
          [-x, -y],
          [x, -y],
          [x, -y + tf],
          [tw / 2, -y + tf],
          [tw / 2, y - tf],
          [x, y - tf],
          [x, y],
          [-x, y],
          [-x, y - tf],
          [-tw / 2, y - tf],
          [-tw / 2, -y + tf],
          [-x, -y + tf],
        ],
        holes: [],
      };
    case 'U':
      return { outer: [...footed, [-x + tw, y - tf], [x, y - tf], [x, y], [-x, y]], holes: [] };
    case 'C':
      return {
        outer: [
          [-x, -y],
          [x, -y],
          [x, -y + lip],
          [x - tw, -y + lip],
          [x - tw, -y + tf],
          [-x + tw, -y + tf],
          [-x + tw, y - tf],
          [x - tw, y - tf],
          [x - tw, y - lip],
          [x, y - lip],
          [x, y],
          [-x, y],
        ],
        holes: [],
      };
    case 'L':
      return { outer: [...footed, [-x + tw, y], [-x, y]], holes: [] };
    case 'SHS':
    case 'RHS':
      return { outer: rectangle(b, h), holes: [rectangle(b - 2 * tw, h - 2 * tw, true)] };
    case 'CHS':
      return { outer: circle(h / 2, false), holes: [circle(h / 2 - tw, true)] };
    case 'FL':
      return { outer: rectangle(b, h), holes: [] };
    case 'RD':
      return { outer: circle(h / 2, false), holes: [] };
  }
}

interface SectionProperties {
  /** Area, mm². */
  readonly area: number;
  /** Second moment of area about the strong (horizontal) axis through the centroid, mm⁴. */
  readonly inertia: number;
  /** Elastic section modulus, mm³. */
  readonly elasticModulus: number;
  /** Plastic section modulus (about the equal-area axis), mm³. */
  readonly plasticModulus: number;
  /** Second moment of area about the weak (vertical) axis through the centroid, mm⁴. */
  readonly minorInertia: number;
}

type Point = readonly [number, number];

/** Signed area, first and second moments (∫y dA, ∫y² dA) of a polygon. */
function moments(points: ReadonlyArray<Point>): { area: number; first: number; second: number } {
  let [area, first, second] = [0, 0, 0];
  points.forEach((current, index) => {
    const next = points[(index + 1) % points.length] as Point;
    const cross = current[0] * next[1] - next[0] * current[1];
    area += cross / 2;
    first += ((current[1] + next[1]) * cross) / 6;
    second += ((current[1] ** 2 + current[1] * next[1] + next[1] ** 2) * cross) / 12;
  });
  return { area, first, second };
}

/** The part of a polygon above (side 1) or below (side −1) the line y = level. */
function clipAt(points: ReadonlyArray<Point>, level: number, side: 1 | -1): Point[] {
  const inside = (point: Point): boolean => side * (point[1] - level) >= 0;
  const result: Point[] = [];
  points.forEach((current, index) => {
    const next = points[(index + 1) % points.length] as Point;
    if (inside(current)) result.push(current);
    if (inside(current) !== inside(next)) {
      const t = (level - current[1]) / (next[1] - current[1]);
      result.push([current[0] + t * (next[0] - current[0]), level]);
    }
  });
  return result;
}

type Moments = { area: number; first: number; second: number };

const addMoments = (sum: Moments, m: Moments): Moments => ({
  area: sum.area + m.area,
  first: sum.first + m.first,
  second: sum.second + m.second,
});

/** Exact section properties from the profile outline (bending about the axis perpendicular to the depth h). Units: mm. */
export function sectionProperties(profile: SteelProfile): SectionProperties {
  const { outer, holes } = profileOutline(profile);
  const loops = [outer, ...holes];
  const signed = (loop: ReadonlyArray<Point>, sign: number): Moments => {
    const m = moments(loop);
    const orientation = Math.sign(m.area) || 1;
    return { area: sign * orientation * m.area, first: sign * orientation * m.first, second: sign * orientation * m.second };
  };
  const total = loops.map((loop, index) => signed(loop, index === 0 ? 1 : -1)).reduce(addMoments, { area: 0, first: 0, second: 0 });
  const centroid = total.first / total.area;
  const inertia = total.second - total.area * centroid ** 2;
  const minor = loops
    .map((loop, index) =>
      signed(
        loop.map(([x, y]): Point => [y, x]),
        index === 0 ? 1 : -1,
      ),
    )
    .reduce(addMoments, { area: 0, first: 0, second: 0 });
  const minorInertia = minor.second - (minor.first * minor.first) / minor.area;
  const ys = outer.map((point) => point[1]);
  const extreme = Math.max(maxOf(ys) - centroid, centroid - minOf(ys));
  // Equal-area (plastic) axis by bisection, then Wpl = Σ |first moment| of both halves about it.
  const areaAbove = (level: number): number =>
    loops.reduce((sum, loop, index) => {
      const part = clipAt(loop, level, 1);
      return part.length < 3 ? sum : sum + signed(part, index === 0 ? 1 : -1).area;
    }, 0);
  const { low, high } = bisect((level) => areaAbove(level) > total.area / 2, minOf(ys), maxOf(ys));
  const axis = (low + high) / 2;
  const plasticModulus = loops.reduce((sum, loop, index) => {
    const sign = index === 0 ? 1 : -1;
    let part = sum;
    for (const side of [1, -1] as const) {
      const piece = clipAt(loop, axis, side);
      if (piece.length < 3) continue;
      const m = signed(piece, sign);
      part += side * (m.first - axis * m.area);
    }
    return part;
  }, 0);
  return { area: total.area, inertia, elasticModulus: inertia / extreme, plasticModulus, minorInertia };
}
