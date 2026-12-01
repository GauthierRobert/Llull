import type { CadDocument } from '@core/model/types';
import { toMetres } from '@core/model/units';
import { isPositiveNumber } from '@lib/isFiniteNumber';
import { pow } from '@lib/pow';

/** m/s²; converts kg to kN (÷ 1000) and tonnes to N (× 1000 × GRAVITY). */
export const GRAVITY = 9.80665;

/** Weight in kN/m of a mass per metre in kg/m. */
export const weightKnPerMetre = (massKgPerMetre: number): number => (massKgPerMetre * GRAVITY) / 1000;

/** Exact powers of ten (`pow(10, n)` is exact for these; a table avoids the fdlibm call on hot paths). */
const EXACT_TENS: readonly number[] = [1, 1e1, 1e2, 1e3, 1e4, 1e5, 1e6, 1e7, 1e8, 1e9, 1e10, 1e11, 1e12];

/** Rounds to `digits` decimals; never returns -0. */
export const round = (value: number, digits = 2): number => {
  const scale = digits >= 0 && digits < EXACT_TENS.length && Number.isInteger(digits) ? (EXACT_TENS[digits] as number) : pow(10, digits);
  return Math.round(value * scale) / scale + 0;
};

/** Millimetres to metres, rounded to 2 decimals. */
export const roundedMetres = (millimetres: number): number => round(millimetres / 1000, 2);

/** Converter from document-unit lengths to millimetres (via metres). */
export const unitsToMm =
  (doc: Pick<CadDocument, 'units'>) =>
  (value: number): number =>
    toMetres(doc, value) * 1000;

/** Name of the first entry that is given but not a finite number > 0, or undefined when all are valid. */
export function firstNonPositive(entries: ReadonlyArray<readonly [name: string, value: number | undefined]>): string | undefined {
  return entries.find(([, value]) => value !== undefined && !isPositiveNumber(value))?.[0];
}
