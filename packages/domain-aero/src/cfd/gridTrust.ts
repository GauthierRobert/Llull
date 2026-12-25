/**
 * Whether the grid of a recorded result is fine enough for its force coefficients. `converged` only says the forces settled in time on that grid; the
 * discretisation error needs a grid study, or at least a grid that is not a staircase. One rule for cfd_report, record_cfd_results and check_cfd.
 */

import { significantNumber } from '@lib/compactNumber';
import type { CfdCase, CfdGridStudy, CfdResultSummary } from './types';

/** Without a grid study: fewer cells along the reference length than this and the body is a staircase (a sphere at 8 cells: Cd 20 % and more too high). */
export const MIN_CELLS_FOR_FORCES = 32;
/** Largest fine-grid GCI (share of the value) of a study whose fine value counts as resolved. */
const MAX_RESOLVED_GCI = 0.05;

export interface GridTrust {
  /** The grid resolves the coefficients: a converging study says so, or (basis `cells`) the grid is at least `MIN_CELLS_FOR_FORCES` fine. */
  readonly resolved: boolean;
  readonly basis: 'grid_study' | 'cells';
  readonly cellsPerReferenceLength: number;
  /** Fine-grid GCI of the study, share of the value. */
  readonly gci?: number;
  readonly problem?: { readonly code: 'CFD_GRID_COARSE' | 'CFD_GRID_NOT_CONVERGED'; readonly message: string };
}

/** `study` = the current (not stale) grid study of the case, if any; it speaks for the result only when its finest level is that result. */
export function gridTrust(cfdCase: CfdCase, result: CfdResultSummary, study?: CfdGridStudy): GridTrust {
  const cells = cfdCase.reference.lengthM / result.grid.finestCellM;
  const base = { cellsPerReferenceLength: cells };
  if (study !== undefined && study.verified && study.levels[0]?.resultsHash === result.resultsHash) {
    const gci = study.status === 'converged_exactly' ? 0 : study.gci21Fine;
    const settled = study.levels.every((level) => level.converged);
    const known = { ...base, basis: 'grid_study' as const, ...(gci === undefined ? {} : { gci }) };
    if (settled && gci !== undefined && gci <= MAX_RESOLVED_GCI) return { ...known, resolved: true };
    const why = !settled
      ? 'a level of the study did not settle in time'
      : gci === undefined
        ? `the study is ${study.status}: no error estimate`
        : `the fine-grid GCI is ${significantNumber(gci * 100, 3)} % of the value (at most ${MAX_RESOLVED_GCI * 100} %)`;
    return { ...known, resolved: false, problem: { code: 'CFD_GRID_NOT_CONVERGED', message: `grid study of ${study.quantity}: ${why}` } };
  }
  // the solver rounds its cell size: a grid asked at the limit is at the limit
  if (cells >= MIN_CELLS_FOR_FORCES * (1 - 1e-6)) return { ...base, basis: 'cells', resolved: true };
  return {
    ...base,
    basis: 'cells',
    resolved: false,
    problem: {
      code: 'CFD_GRID_COARSE',
      message:
        `${significantNumber(cells, 3)} cells along the reference length (at least ${MIN_CELLS_FOR_FORCES} without a grid study): the body is a ` +
        'staircase, the force coefficients can be tens of percent off',
    },
  };
}
