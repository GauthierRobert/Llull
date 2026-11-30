/**
 * DIMENSION entities and DIMSTYLE records of an ASCII DXF, read into the points and style fields `import_dxf` needs: the kinds llull
 * has (rotated horizontal / vertical, aligned, angular, diameter, radius) at their definition points; anything else is not read here.
 */

import type { Vec3 } from '../model/vectors';
import { toRadians } from './angle';
import { type DxfRecord, codeNumber, codeValue, decodeDxfText, decodeTextControls, point } from './dxfRecord';
import { LLULL_APP } from './dxfReadShapes';
import { DIMSTYLE_ARROW_TAG } from './dxfDimension';

/** A dimension at its definition points (world space, before unit scaling). */
export interface DxfDimensionShape {
  readonly kind: 'dimension';
  readonly dimensionKind: 'linear' | 'aligned' | 'radial' | 'diameter' | 'angular';
  /** linear / aligned: the two extension-line origins; radial: centre, point on the circle; diameter: the two opposite circle points; angular from 3 points: vertex, first, second arm; angular from 2 lines: first start / end, second start / end. */
  readonly points: readonly Vec3[];
  /** linear / aligned: a point on the dimension line; angular: a point on the dimension arc; null for radial / diameter. */
  readonly through: Vec3 | null;
  /** linear: the dimension line is vertical (measures the y difference). */
  readonly vertical: boolean;
  /** The explicit text (`<>` = the measurement), or null when the dimension shows its measurement. */
  readonly text: string | null;
  /** DIMSTYLE name (group 3). */
  readonly styleName: string;
}

export type DimensionRead = DxfDimensionShape | null;

const MAX_TEXT_LENGTH = 1000;
const ANGLE_TOLERANCE = 1e-6;
const EPSILON = 1e-9;

const finite = (p: Vec3): boolean => p.every(Number.isFinite);
const dist = (a: Vec3, b: Vec3): number => Math.hypot(a[0] - b[0], a[1] - b[1]);

/** Group 1 as the label of the dimension: empty and `<>` mean none. */
function labelOf(record: DxfRecord): string | null {
  const raw = codeValue(record, 1);
  if (raw === undefined || raw === '' || raw === '<>') return null;
  return decodeTextControls(decodeDxfText(raw)).slice(0, MAX_TEXT_LENGTH);
}

function build(
  record: DxfRecord,
  dimensionKind: DxfDimensionShape['dimensionKind'],
  points: Vec3[],
  through: Vec3 | null,
  vertical = false,
): DimensionRead {
  if (!points.every(finite) || (through !== null && !finite(through))) return null;
  return {
    kind: 'dimension',
    dimensionKind,
    points,
    through,
    vertical,
    text: labelOf(record),
    styleName: decodeDxfText(codeValue(record, 3) ?? 'Standard'),
  };
}

/** Intersection of the infinite lines (a, b) and (c, d) (z of `a`), or null when parallel or degenerate. */
export function lineIntersection(a: Vec3, b: Vec3, c: Vec3, d: Vec3): Vec3 | null {
  const [rx, ry, sx, sy] = [b[0] - a[0], b[1] - a[1], d[0] - c[0], d[1] - c[1]];
  const [lr, ls] = [Math.hypot(rx, ry), Math.hypot(sx, sy)];
  const cross = rx * sy - ry * sx;
  if (!(lr > EPSILON && ls > EPSILON) || Math.abs(cross) <= ANGLE_TOLERANCE * lr * ls) return null;
  const t = ((c[0] - a[0]) * sy - (c[1] - a[1]) * sx) / cross;
  return [a[0] + t * rx, a[1] + t * ry, a[2]];
}

const farther = (vertex: Vec3, a: Vec3, b: Vec3): Vec3 => (dist(vertex, a) >= dist(vertex, b) ? a : b);

/** True when the direction vertex -> `at` lies inside the minor angle between the arms (llull measures that angle only). */
function inMinorSector(vertex: Vec3, first: Vec3, second: Vec3, at: Vec3): boolean {
  const [ax, ay, bx, by, tx, ty] = [
    first[0] - vertex[0],
    first[1] - vertex[1],
    second[0] - vertex[0],
    second[1] - vertex[1],
    at[0] - vertex[0],
    at[1] - vertex[1],
  ];
  const side = ax * by - ay * bx;
  return side * (ax * ty - ay * tx) >= 0 && side * (tx * by - ty * bx) >= 0;
}

function linearOrAligned(record: DxfRecord, world: (p: Vec3) => Vec3, rotation: number, aligned: boolean): DimensionRead {
  const [first, second, through] = [world(point(record, 3)), world(point(record, 4)), world(point(record))];
  if (dist(first, second) <= EPSILON) return null;
  if (aligned) return build(record, 'aligned', [first, second], through);
  const turns = (toRadians(codeNumber(record, 50, 0)) + rotation) / (Math.PI / 2);
  const quarter = Math.round(turns);
  if (Math.abs(turns - quarter) > ANGLE_TOLERANCE) return null;
  const vertical = Math.abs(quarter) % 2 === 1;
  const [dx, dy] = [Math.abs(second[0] - first[0]), Math.abs(second[1] - first[1])];
  // llull measures whichever of x / y dominates: the file's direction must be that one
  return (vertical ? dy > dx : dx >= dy) ? build(record, 'linear', [first, second], through, vertical) : null;
}

/**
 * The dimension of a DIMENSION record.
 * @failure ordinate type, an oblique / rotated linear dimension, a text direction llull does not draw, coincident or parallel points, a mirrored or
 *   non-uniformly scaled block insert -> null (the caller keeps the dimension's block geometry instead)
 */
export function readDimension(record: DxfRecord, world: (local: Vec3) => Vec3, rotation: number, uniform: boolean): DimensionRead {
  if (!uniform) return null;
  switch (codeNumber(record, 70, -1) & 7) {
    case 0:
      return linearOrAligned(record, world, rotation, false);
    case 1:
      return linearOrAligned(record, world, rotation, true);
    case 2: {
      const [a, b, c, d, arc] = [point(record, 3), point(record, 4), point(record, 5), point(record), point(record, 6)].map(world) as [
        Vec3,
        Vec3,
        Vec3,
        Vec3,
        Vec3,
      ];
      const vertex = lineIntersection(a, b, c, d);
      if (vertex === null || !inMinorSector(vertex, farther(vertex, a, b), farther(vertex, c, d), arc)) return null;
      return build(record, 'angular', [a, b, c, d], arc);
    }
    case 3:
    case 4: {
      const diameter = (codeNumber(record, 70, 0) & 7) === 3;
      const [first, rim] = [world(point(record)), world(point(record, 5))];
      return dist(first, rim) <= EPSILON ? null : build(record, diameter ? 'diameter' : 'radial', [first, rim], null);
    }
    case 5: {
      const [arc, first, second, vertex] = [point(record), point(record, 3), point(record, 4), point(record, 5)].map(world) as [
        Vec3,
        Vec3,
        Vec3,
        Vec3,
      ];
      return dist(vertex, first) > EPSILON &&
        dist(vertex, second) > EPSILON &&
        dist(vertex, arc) > EPSILON &&
        inMinorSector(vertex, first, second, arc)
        ? build(record, 'angular', [vertex, first, second], arc)
        : null;
    }
    default:
      return null;
  }
}

/** The fields of a DIMSTYLE record llull dimension styles keep (lengths multiplied by DIMSCALE); absent or invalid ones are left out. */
export interface DxfDimStyle {
  readonly name: string;
  readonly textHeight?: number;
  readonly arrowSize?: number;
  readonly arrowStyle: 'open' | 'closed' | 'tick' | 'dot' | 'none';
  readonly extensionGap?: number;
  readonly extensionBeyond?: number;
  readonly decimals?: number;
  readonly angularDecimals?: number;
  readonly separator: '.' | ',';
  readonly prefix: string;
  readonly suffix: string;
}

const ARROWS: ReadonlySet<string> = new Set(['open', 'closed', 'tick', 'dot', 'none']);

/** The arrow shape llull recorded in the record's `LLULL` data, else tick (DIMTSZ > 0), none (DIMASZ 0) or the default closed arrow. */
function arrowOf(record: DxfRecord): DxfDimStyle['arrowStyle'] {
  const start = record.codes.findIndex(([code, value]) => code === 1001 && value === LLULL_APP);
  const tagged =
    start < 0 ? undefined : record.codes.slice(start).find(([code, value]) => code === 1000 && value.startsWith(DIMSTYLE_ARROW_TAG));
  const name = tagged?.[1].slice(DIMSTYLE_ARROW_TAG.length) ?? '';
  if (ARROWS.has(name)) return name as DxfDimStyle['arrowStyle'];
  if (codeNumber(record, 142, 0) > 0) return 'tick';
  return codeNumber(record, 41, 1) === 0 ? 'none' : 'closed';
}

/** DIMPOST `prefix<>suffix`; without `<>` the whole text is a suffix. */
function affixes(post: string): { prefix: string; suffix: string } {
  const at = post.indexOf('<>');
  return at < 0 ? { prefix: '', suffix: post } : { prefix: post.slice(0, at), suffix: post.slice(at + 2) };
}

export function readDimStyle(record: DxfRecord, name: string): DxfDimStyle {
  const scale = codeNumber(record, 40, 1);
  const factor = scale > 0 ? scale : 1;
  const length = (code: number, positive: boolean): number | undefined => {
    const raw = codeValue(record, code);
    const value = raw === undefined ? Number.NaN : Number(raw) * factor;
    return Number.isFinite(value) && (positive ? value > 0 : value >= 0) ? value : undefined;
  };
  const count = (code: number): number | undefined => {
    const value = codeNumber(record, code, -1);
    return Number.isInteger(value) && value >= 0 ? value : undefined;
  };
  const tick = length(142, true);
  const [textHeight, arrowSize, extensionGap, extensionBeyond] = [
    length(140, true),
    length(41, true) ?? tick,
    length(42, false),
    length(44, false),
  ];
  const [decimals, angularDecimals] = [count(271), count(179)];
  const { prefix, suffix } = affixes(decodeDxfText(codeValue(record, 3) ?? ''));
  return {
    name,
    ...(textHeight === undefined ? {} : { textHeight }),
    ...(arrowSize === undefined ? {} : { arrowSize }),
    ...(extensionGap === undefined ? {} : { extensionGap }),
    ...(extensionBeyond === undefined ? {} : { extensionBeyond }),
    ...(decimals === undefined ? {} : { decimals }),
    ...(angularDecimals === undefined ? {} : { angularDecimals }),
    arrowStyle: arrowOf(record),
    separator: codeNumber(record, 278, 46) === 44 ? ',' : '.',
    prefix,
    suffix,
  };
}
