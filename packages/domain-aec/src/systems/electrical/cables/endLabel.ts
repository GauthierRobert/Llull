/** Text of a cable end: its equipment tag, else its point. */

import type { CableEnd } from '../model';

export const endLabel = (end: CableEnd): string =>
  end.equipment ?? (end.point === undefined ? '' : end.point.map((value) => +value.toFixed(1)).join(', '));
