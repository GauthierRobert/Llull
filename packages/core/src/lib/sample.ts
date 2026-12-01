/** Element `index` of a numeric array or typed array for a loop already bounded by the array's size: no throw, no fallback branch (an out-of-range read is NaN, not a silent 0). */
export const sample = (values: ArrayLike<number>, index: number): number => values[index] as number;
