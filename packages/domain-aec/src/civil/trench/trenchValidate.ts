/** Load validation of a trench: the same bounds as add_trench / update_trench (bounds.ts), so a loaded file passes exactly what the commands accept. */

import type { Vec2 } from '@core/model/types';
import { isFiniteNumber, isNonNegativeNumber, isPositiveNumber } from '@lib/isFiniteNumber';
import { isRecord } from '@lib/isRecord';
import { isStringArray } from '@lib/isStringArray';
import { validateHorizontal } from '../alignment/alignmentGeometry';
import { MAX_SIDE_SLOPE, MAX_TRENCH_CONTAINS, MAX_TRENCH_ID_LENGTH, MAX_TRENCH_POINTS } from './bounds';

type Check = (object: Record<string, unknown>) => string | null;

const demand = (condition: boolean, message: string): string | null => (condition ? null : message);
const optional = (value: unknown, test: (value: unknown) => boolean): boolean => value === undefined || test(value);

function isPlan(value: unknown): value is Vec2[] {
  return (
    Array.isArray(value) &&
    value.length >= 2 &&
    value.length <= MAX_TRENCH_POINTS &&
    value.every((item) => Array.isArray(item) && item.length === 2 && item.every(isFiniteNumber))
  );
}

function sectionError(value: unknown): string | null {
  if (!isRecord(value)) return 'section must be an object';
  const { type, bottomWidth, sideSlope } = value;
  if (type !== 'rectangular' && type !== 'trapezoidal') return 'section.type must be rectangular or trapezoidal';
  if (!isPositiveNumber(bottomWidth)) return 'section.bottomWidth must be > 0';
  if (!isFiniteNumber(sideSlope) || sideSlope < 0 || sideSlope > MAX_SIDE_SLOPE)
    return `section.sideSlope must be in [0, ${MAX_SIDE_SLOPE}]`;
  return (type === 'rectangular') === (sideSlope === 0) ? null : 'a rectangular section has sideSlope 0, a trapezoidal one sideSlope > 0';
}

function carrierError(object: Record<string, unknown>): string | null {
  const carrier = object['carrier'];
  if (carrier !== undefined && !(isRecord(carrier) && isPositiveNumber(carrier['width']) && isPositiveNumber(carrier['height'])))
    return 'carrier needs width > 0 and height > 0';
  const section = object['section'];
  if (carrier !== undefined && isRecord(carrier) && isRecord(section) && isPositiveNumber(section['bottomWidth'])) {
    const surround = isFiniteNumber(object['surround']) ? object['surround'] : 0;
    if ((carrier['width'] as number) + 2 * surround > (section['bottomWidth'] as number))
      return 'the carrier and its surround are wider than the trench bottom';
  }
  return object['surround'] !== undefined && carrier === undefined ? 'surround needs a carrier' : null;
}

/** A curve radius below the top half-width of the excavation folds the inside of the body (and the swept volume is no longer area x length): refused. */
function curveProblem(o: Record<string, unknown>): string | null {
  const section = o['section'];
  const [ground, start, end] = [o['groundElevation'], o['startInvert'], o['endInvert']];
  if (!isRecord(section) || !Array.isArray(o['radii'])) return null;
  // With a surface the depth is only known against its TIN: add_trench / update_trench judge it there (trenchCurveProblem).
  if (![ground, start, end, section['bottomWidth'], section['sideSlope']].every(isFiniteNumber)) return null;
  const deepest = Math.max((ground as number) - (start as number), (ground as number) - (end as number));
  const halfTop = (section['bottomWidth'] as number) / 2 + (section['sideSlope'] as number) * deepest;
  const tight = (o['radii'] as unknown[]).findIndex((radius) => isFiniteNumber(radius) && radius > 0 && radius < halfTop);
  return tight < 0
    ? null
    : `the curve at point ${tight + 1} has a radius below the top half-width of the trench (${+halfTop.toFixed(3)}): the inside of the excavation would fold`;
}

interface Group {
  /** Stable refusal code of the command that builds a candidate failing this check. */
  readonly code: string;
  /** Parameter the check is about. */
  readonly path: string;
  readonly check: Check;
}

/** The checks of a trench object, each with the command refusal code and parameter it maps to (appended to the civil validator). */
export const TRENCH_CHECKS: readonly Group[] = [
  {
    code: 'TRN_PATH_INVALID',
    path: 'points',
    check: (o) => demand(isPlan(o['points']), `points must be 2 to ${MAX_TRENCH_POINTS} [x, y] points`),
  },
  {
    code: 'TRN_PATH_INVALID',
    path: 'radii',
    check: (o) => demand(Array.isArray(o['radii']) && (o['radii'] as unknown[]).every(isFiniteNumber), 'radii must be numbers'),
  },
  {
    code: 'TRN_PATH_INVALID',
    path: 'radii',
    check: (o) => (isPlan(o['points']) && Array.isArray(o['radii']) ? validateHorizontal(o['points'], o['radii'] as number[]) : null),
  },
  { code: 'TRN_PATH_INVALID', path: 'radii', check: (o) => curveProblem(o) },
  { code: 'TRN_SECTION_INVALID', path: 'section', check: (o) => sectionError(o['section']) },
  { code: 'TRN_SECTION_INVALID', path: 'carrier', check: carrierError },
  {
    code: 'TRN_DEPTH_INVALID',
    path: 'startInvert',
    check: (o) => demand(isFiniteNumber(o['startInvert']) && isFiniteNumber(o['endInvert']), 'startInvert and endInvert must be numbers'),
  },
  {
    code: 'TRN_DEPTH_INVALID',
    path: 'groundElevation',
    check: (o) =>
      demand(
        (o['groundElevation'] === undefined) !== (o['surfaceId'] === undefined) &&
          optional(o['groundElevation'], isFiniteNumber) &&
          optional(o['surfaceId'], (id) => typeof id === 'string' && id.length > 0 && id.length <= MAX_TRENCH_ID_LENGTH),
        'give exactly one of groundElevation (a number) and surfaceId (a civil surface id)',
      ),
  },
  {
    code: 'TRN_DEPTH_INVALID',
    path: 'startInvert',
    check: (o) =>
      isFiniteNumber(o['groundElevation']) && isFiniteNumber(o['startInvert']) && isFiniteNumber(o['endInvert'])
        ? demand(
            o['startInvert'] < o['groundElevation'] && o['endInvert'] < o['groundElevation'],
            'the inverts must be below the ground elevation',
          )
        : null,
  },
  {
    code: 'TRN_SECTION_INVALID',
    path: 'bedding',
    check: (o) =>
      demand(
        optional(o['bedding'], isNonNegativeNumber) &&
          optional(o['surround'], isNonNegativeNumber) &&
          optional(o['minCover'], isNonNegativeNumber),
        'bedding, surround and minCover must be >= 0',
      ),
  },
  {
    code: 'TRN_SECTION_INVALID',
    path: 'concreteBed',
    check: (o) =>
      demand(
        optional(o['concreteBed'], (value) => typeof value === 'boolean'),
        'concreteBed must be a boolean',
      ),
  },
  {
    code: 'TRN_CONTAINED_UNKNOWN',
    path: 'contains',
    check: (o) =>
      demand(
        optional(
          o['contains'],
          (ids) =>
            isStringArray(ids) &&
            ids.length <= MAX_TRENCH_CONTAINS &&
            ids.every((id) => id.length > 0 && id.length <= MAX_TRENCH_ID_LENGTH),
        ),
        `contains must be up to ${MAX_TRENCH_CONTAINS} ids`,
      ),
  },
];

export const trenchChecks: readonly Check[] = TRENCH_CHECKS.map((group) => group.check);
