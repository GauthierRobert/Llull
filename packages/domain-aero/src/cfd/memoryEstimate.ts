/**
 * Cell count, device memory and run-time estimate of a case before any solve (TECHNICAL_SPEC §5.1 step 11, §8, FR-CFD-05). Bytes per cell
 * come from the §8 table; the grid layouts (one uniform grid for LBM, as built; octree band for Euler) and the throughputs are named llull
 * defaults, reported as such, to be confirmed by VC-CFD-50 (allocation) and VC-CFD-54 (throughput).
 */

import type { CfdQuality, CfdSolver } from '@aero/cfd/types';
import type { Box } from './domainSizing';
import { powInt } from '@lib/powInt';
import { pow } from '@lib/pow';
import { maxOf } from '@lib/arrayExtrema';

export const CELLS_PER_REFERENCE_LENGTH: Readonly<Record<CfdQuality, number>> = { draft: 64, standard: 128, fine: 256 };
/**
 * Stored bytes per cell of the solver layouts. LBM (as built, TECHNICAL_SPEC §13 M2): D3Q19 populations (two copies on the GPU, one in-place AA array on the CPU), flags, body, density,
 * velocity, force and the averages — 204 B in the GPU's f32 layout, 247 B in the CPU twin's f64 layout (in-place AA streaming); the job reports both in
 * `result.json` (`memory`), which the native server test ties to these numbers. Euler (not built): the §8 SSP-RK3 figure.
 */
export const LBM_BYTES_PER_CELL = { gpu: 204, cpu: 247 } as const;
/** The device the memory check targets: the GPU layout for LBM. */
export const BYTES_PER_CELL: Readonly<Record<CfdSolver, number>> = { lbm: LBM_BYTES_PER_CELL.gpu, euler: 144 };
/** Share of the device memory a case may use (20 % reserve for the OS and the renderer). */
export const MEMORY_BUDGET_FRACTION = 0.8;

/** Most cells the LBM solver accepts, on any device (`DEFAULT_CELL_CAP`, solver/crates/llull-flow-lbm/src/job/spec.rs). */
export const LBM_CELL_CAP = 20_000_000;
const LBM_LATTICE_SPEED = 0.1 / Math.sqrt(3);
const LBM_FLOW_THROUGHS = 3;
const LBM_MCUPS = 1000;
const EULER_ITERATIONS = 3000;
const EULER_MCUPS = 100;
const EULER_SURFACE_BAND = 8;

export interface EstimateInput {
  readonly solver: CfdSolver;
  readonly cellsPerReferenceLength: number;
  readonly referenceLengthM: number;
  /** The box that is solved: the half domain when symmetric. */
  readonly domain: Box;
  readonly body: Box;
  /** Surface area of the part of the body inside the domain (half when symmetric), m². */
  readonly surfaceAreaM2: number;
  readonly deviceMemoryBytes?: number | undefined;
}

export interface Estimate {
  readonly solver: CfdSolver;
  readonly cellsPerReferenceLength: number;
  readonly targetCellM: number;
  readonly cells: number;
  readonly levels: number;
  readonly bytesPerCell: number;
  readonly bytes: number;
  /** The CPU twin (f64) needs more per cell; null for solvers without a CPU layout figure. */
  readonly cpuBytes: number | null;
  readonly deviceMemoryBytes: number | null;
  /** Most cells the solver accepts, whatever the device; null for a solver without a cap. */
  readonly cellCap: number | null;
  /** Null without a device memory figure. */
  readonly fitsDevice: boolean | null;
  readonly fitsSolver: boolean;
  /** Largest cellsPerReferenceLength within the device budget and the cell cap (only when it does not fit now). */
  readonly largestFittingCellsPerReferenceLength: number | null;
  readonly timeEstimateS: number;
  readonly basis: string[];
}

const volume = (box: Box): number => [0, 1, 2].reduce((v, axis) => v * Math.max(0, (box.max[axis] ?? 0) - (box.min[axis] ?? 0)), 1);

/** Cells of the uniform LBM grid as the solver builds it: whole cells covering the domain plus one face layer on every side (`build_domain`). */
function lbmCells(input: EstimateInput, n: number): number {
  const h = input.referenceLengthM / n;
  return [0, 1, 2].reduce(
    (cells, axis) => cells * (Math.max(1, Math.ceil(((input.domain.max[axis] ?? 0) - (input.domain.min[axis] ?? 0)) / h)) + 2),
    1,
  );
}

/** Coarsening levels above the finest cell until the cell is an eighth of the body length (never negative). */
const octreeLevels = (input: EstimateInput, h: number): number => {
  const length = maxOf([0, 1, 2].map((a) => (input.body.max[a] ?? 0) - (input.body.min[a] ?? 0)));
  return Math.max(0, Math.ceil(Math.log2(length / (8 * h))));
};

/** Octree: a band of 8 cell layers (geometric over coarser levels) on the surface, plus the bulk at the coarsest level. */
function eulerCells(input: EstimateInput, n: number): number {
  const h = input.referenceLengthM / n;
  return (
    (EULER_SURFACE_BAND * input.surfaceAreaM2 * (4 / 3)) / h ** 2 + volume(input.domain) / powInt(h * pow(2, octreeLevels(input, h)), 3)
  );
}

const cellCount = (input: EstimateInput, n: number): number => (input.solver === 'lbm' ? lbmCells(input, n) : eulerCells(input, n));

/** Largest integer N <= `from` whose estimate stays within `budgetBytes` (0 when even N = 1 does not). */
function largestFitting(input: EstimateInput, from: number, budgetBytes: number): number {
  let low = 0;
  let high = from;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (cellCount(input, mid) * BYTES_PER_CELL[input.solver] <= budgetBytes) low = mid;
    else high = mid - 1;
  }
  return low;
}

/**
 * @invariant bytes = cells × bytes per cell; the time is an order of magnitude from a target throughput that is not measured yet
 */
export function estimateCase(input: EstimateInput): Estimate {
  const n = input.cellsPerReferenceLength;
  const cells = Math.round(cellCount(input, n));
  const bytes = cells * BYTES_PER_CELL[input.solver];
  const h = input.referenceLengthM / n;
  const budget = input.deviceMemoryBytes === undefined ? null : input.deviceMemoryBytes * MEMORY_BUDGET_FRACTION;
  const fits = budget === null ? null : bytes <= budget;
  const cellCap = input.solver === 'lbm' ? LBM_CELL_CAP : null;
  const fitsSolver = cellCap === null || cells <= cellCap;
  const limit = Math.min(budget ?? Infinity, cellCap === null ? Infinity : cellCap * BYTES_PER_CELL[input.solver]);
  const stepsLbm = (LBM_FLOW_THROUGHS * (input.domain.max[0] - input.domain.min[0])) / h / LBM_LATTICE_SPEED;
  const timeEstimateS = input.solver === 'lbm' ? (cells * stepsLbm) / (LBM_MCUPS * 1e6) : (cells * EULER_ITERATIONS) / (EULER_MCUPS * 1e6);
  return {
    solver: input.solver,
    cellsPerReferenceLength: n,
    targetCellM: h,
    cells,
    levels: input.solver === 'lbm' ? 1 : octreeLevels(input, h) + 1,
    bytesPerCell: BYTES_PER_CELL[input.solver],
    bytes,
    cpuBytes: input.solver === 'lbm' ? cells * LBM_BYTES_PER_CELL.cpu : null,
    deviceMemoryBytes: input.deviceMemoryBytes ?? null,
    cellCap,
    fitsDevice: fits,
    fitsSolver,
    largestFittingCellsPerReferenceLength: fits === false || !fitsSolver ? largestFitting(input, n, limit) : null,
    timeEstimateS,
    basis: [
      `bytes per cell ${BYTES_PER_CELL[input.solver]} (${input.solver === 'lbm' ? `GPU f32 layout; CPU f64 twin ${LBM_BYTES_PER_CELL.cpu}` : 'TECHNICAL_SPEC §8'}), ${MEMORY_BUDGET_FRACTION * 100} % of the device memory usable`,
      input.solver === 'lbm'
        ? `grid: one uniform grid over the domain, at most ${LBM_CELL_CAP} cells; ${LBM_FLOW_THROUGHS} flow-throughs at lattice Mach 0.1, target ${LBM_MCUPS} Mcell-updates/s (not measured: VC-CFD-54)`
        : `grid: octree with a ${EULER_SURFACE_BAND}-layer band on the surface (named default); ${EULER_ITERATIONS} iterations at ${EULER_MCUPS} Mcell-updates/s (assumed, not measured: VC-CFD-54)`,
    ],
  };
}
