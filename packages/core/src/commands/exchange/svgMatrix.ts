/** SVG affine matrices, `transform` attribute lists and lengths with units. Pure; malformed input yields null, never a throw. */

import type { Vec2 } from '../../model/types';

/** [a, b, c, d, e, f]: x' = a·x + c·y + e, y' = b·x + d·y + f (the SVG `matrix(a b c d e f)`). */
export type Matrix = readonly [number, number, number, number, number, number];

const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];

/** `outer` applied after `inner`. */
export function multiply(outer: Matrix, inner: Matrix): Matrix {
  const [a, b, c, d, e, f] = outer;
  const [p, q, r, s, t, u] = inner;
  return [a * p + c * q, b * p + d * q, a * r + c * s, b * r + d * s, a * t + c * u + e, b * t + d * u + f];
}

export const apply = (m: Matrix, [x, y]: Vec2): Vec2 => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** Relative tolerance of the shape tests below. */
const EPS = 1e-9;

/** Uniform scale (and optional mirror) plus rotation: circles stay circles. */
export function isSimilarity(m: Matrix): boolean {
  const [a, b, c, d] = m;
  const [u, v] = [Math.hypot(a, b), Math.hypot(c, d)];
  return u > 0 && Math.abs(u - v) <= EPS * u && Math.abs(a * c + b * d) <= EPS * u * v;
}

/** Maps axis-aligned boxes to axis-aligned boxes: no rotation or skew other than quarter turns. */
export function isAxisAligned(m: Matrix): 'straight' | 'swapped' | null {
  const [a, b, c, d] = m;
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d));
  if (!(scale > 0)) return null;
  if (Math.abs(b) <= EPS * scale && Math.abs(c) <= EPS * scale) return 'straight';
  return Math.abs(a) <= EPS * scale && Math.abs(d) <= EPS * scale ? 'swapped' : null;
}

const SEPARATOR = /[\s,]*/y;
const NUMBER = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y;

/** Numbers separated by commas / whitespace; null when anything else is in the way or a number is not finite. */
export function parseNumberList(text: string): number[] | null {
  const numbers: number[] = [];
  let at = 0;
  for (;;) {
    SEPARATOR.lastIndex = at;
    SEPARATOR.exec(text);
    at = SEPARATOR.lastIndex;
    if (at >= text.length) return numbers;
    NUMBER.lastIndex = at;
    const match = NUMBER.exec(text);
    if (match === null) return null;
    const value = Number(match[0]);
    if (!Number.isFinite(value)) return null;
    numbers.push(value);
    at = NUMBER.lastIndex;
  }
}

const rotation = (degrees: number): Matrix => {
  const angle = (degrees * Math.PI) / 180;
  return [Math.cos(angle), Math.sin(angle), -Math.sin(angle), Math.cos(angle), 0, 0];
};

function oneTransform(name: string, n: readonly number[]): Matrix | null {
  const [p = 0, q = 0, r = 0, s = 0, t = 0, u = 0] = n;
  switch (name) {
    case 'matrix':
      return n.length === 6 ? [p, q, r, s, t, u] : null;
    case 'translate':
      return n.length === 1 || n.length === 2 ? [1, 0, 0, 1, p, q] : null;
    case 'scale':
      return n.length === 1 || n.length === 2 ? [p, 0, 0, n.length === 2 ? q : p, 0, 0] : null;
    case 'rotate':
      if (n.length === 1) return rotation(p);
      return n.length === 3 ? multiply([1, 0, 0, 1, q, r], multiply(rotation(p), [1, 0, 0, 1, -q, -r])) : null;
    case 'skewX':
      return n.length === 1 ? [1, 0, Math.tan((p * Math.PI) / 180), 1, 0, 0] : null;
    case 'skewY':
      return n.length === 1 ? [1, Math.tan((p * Math.PI) / 180), 0, 1, 0, 0] : null;
    default:
      return null;
  }
}

/** Longest `transform` attribute read (a longer one is malformed). */
const MAX_TRANSFORM_CHARS = 4096;
const TRANSFORM_ITEM = /^\s*,?\s*([A-Za-z]+)\s*\(([^()]*)\)/;

/**
 * Matrix of a `transform` attribute (items composed left to right: the first is outermost); identity for an empty list.
 * @failure unknown function, wrong argument count, non-finite number, trailing garbage -> null
 */
export function parseTransform(text: string): Matrix | null {
  if (text.length > MAX_TRANSFORM_CHARS) return null;
  let rest = text;
  let result = IDENTITY;
  while (rest.trim() !== '') {
    const item = TRANSFORM_ITEM.exec(rest);
    if (item === null) return null;
    const numbers = parseNumberList(item[2] as string);
    const matrix = numbers === null ? null : oneTransform(item[1] as string, numbers);
    if (matrix === null) return null;
    result = multiply(result, matrix);
    rest = rest.slice(item[0].length);
  }
  return result;
}

/** Millimetres per CSS unit (1 in = 96 px = 72 pt = 6 pc). */
const MM_PER_CSS: Readonly<Record<string, number>> = { '': 25.4 / 96, px: 25.4 / 96, mm: 1, cm: 10, in: 25.4, pt: 25.4 / 72, pc: 25.4 / 6 };

/** A length attribute in millimetres (unitless = px); null for a missing / relative (%, em) / malformed value. */
export function lengthMm(text: string | undefined): number | null {
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([A-Za-z]*)\s*$/.exec(text ?? '');
  const factor = match === null ? undefined : MM_PER_CSS[(match[2] as string).toLowerCase()];
  const value = match === null ? NaN : Number(match[1]);
  return factor === undefined || !Number.isFinite(value) ? null : value * factor;
}

/** A plain user-unit number attribute (`x`, `r`, `cx` …; a unit suffix is ignored, as the usual px / unitless case); 0 when absent, null when malformed. */
export function userNumber(text: string | undefined): number | null {
  if (text === undefined) return 0;
  const match = /^\s*([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*(?:px)?\s*$/.exec(text);
  const value = match === null ? NaN : Number(match[1]);
  return Number.isFinite(value) ? value : null;
}
