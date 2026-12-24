// What the panel proposes for a new flow case, from the box around the solids seen along the flow (+X): the reference quantities, and a
// domain and grid that fit a desktop machine. Pure. The user can type other values; `create_cfd_case` validates them.

import { LBM_CELL_CAP } from '@aero/index';
import { entityBoundsInDoc, mergeBounds } from '@core/geometry/bounds';
import { toMetres } from '@core/model/units';
import type { CadDocument, EntityId, Vec3 } from '@core/model/types';
import type { FlowCase } from './flowData';

interface BodyBox {
  readonly min: Vec3;
  readonly max: Vec3;
}

/** Metres. null when nothing is selected or the solids have no thickness. */
export function bodyBox(doc: CadDocument, entityIds: readonly EntityId[]): BodyBox | null {
  const [first, ...rest] = entityIds.flatMap((id) => doc.entities[id] ?? []);
  if (first === undefined) return null;
  const { min, max } = rest.reduce((all, entity) => mergeBounds(all, entityBoundsInDoc(doc, entity)), entityBoundsInDoc(doc, first));
  const metres = (point: Readonly<Vec3>): Vec3 => [toMetres(doc, point[0]), toMetres(doc, point[1]), toMetres(doc, point[2])];
  const box = { min: metres(min), max: metres(max) };
  return sidesOf(box).every((side) => side > 0) ? box : null;
}

const sidesOf = ({ min, max }: BodyBox): Vec3 => [max[0] - min[0], max[1] - min[1], max[2] - min[2]];

/** Frontal area and length along the flow (the narrower width of a plate facing it): they only scale the coefficients (Cd, Cl), never the computed forces. */
export function boxReference(box: BodyBox): { areaM2: number; lengthM: number } {
  const [length, width, height] = sidesOf(box);
  return { areaM2: width * height, lengthM: Math.max(length, Math.min(width, height)) };
}

export type FlowDetail = 'quick' | 'detailed';

/** The solver fills the whole domain with cells of one size: the budget, not a resolution per length, is what decides whether a run fits. */
const CELL_BUDGET: Readonly<Record<FlowDetail, number>> = { quick: 5e5, detailed: 1.2e7 };
/** Room around the body, in body sizes: tighter than the external_aero rule, so that the cells go to the body. */
const ROOM = { upstream: 2, side: 2.5, downstream: 4 } as const;
/** Range `create_cfd_case` accepts. */
const CELLS_PER_LENGTH = { min: 8, max: 2048 } as const;

/** Below this the body is a staircase: the picture is right, the forces are not. */
export const TRUSTED_CELLS_PER_LENGTH = 32;

interface FlowGrid {
  readonly cellsPerReferenceLength: number;
  readonly domain: { readonly rule: 'custom'; readonly box: BodyBox };
}

/** Box around the body with `size` as the unit of room. */
function boxAround({ min, max }: BodyBox, size: number): BodyBox {
  const side = ROOM.side * size;
  return {
    min: [min[0] - ROOM.upstream * size, min[1] - side, min[2] - side],
    max: [max[0] + ROOM.downstream * size, max[1] + side, max[2] + side],
  };
}

const volumeOf = (box: BodyBox): number => sidesOf(box).reduce((product, length) => product * length, 1);

/**
 * The domain around the body and the finest grid that keeps to the budget. The room follows the longest side; a slender body (a wing, a
 * mast) would then fill the domain with cells far from it, so the room shrinks as far as its chord to reach a useful resolution.
 */
export function flowGrid(body: BodyBox, lengthM: number, detail: FlowDetail): FlowGrid {
  const [length, width, height] = sidesOf(body);
  const longest = Math.max(length, width, height);
  const chord = Math.max(length, Math.min(width, height));
  const useful = detail === 'detailed' ? TRUSTED_CELLS_PER_LENGTH : CELLS_PER_LENGTH.min;
  const fittingFor = (size: number): number => Math.floor(lengthM * Math.cbrt(CELL_BUDGET[detail] / volumeOf(boxAround(body, size))));
  let size = longest;
  while (size > chord && fittingFor(size) < useful) size = Math.max(chord, size * 0.9);
  const fitting = fittingFor(size);
  // A multiple of 4 can also prove its accuracy (`allowsGridStudy`).
  const cells = fitting >= 32 ? fitting - (fitting % 4) : fitting;
  return {
    cellsPerReferenceLength: Math.min(CELLS_PER_LENGTH.max, Math.max(CELLS_PER_LENGTH.min, cells)),
    domain: { rule: 'custom', box: boxAround(body, size) },
  };
}

/** The solver takes this grid (its own count: whole cells, plus one layer on each side). */
export function solverTakes(box: BodyBox, cellM: number): boolean {
  return sidesOf(box).reduce((count, side) => count * (Math.ceil(side / cellM) + 2), 1) <= LBM_CELL_CAP;
}

/** Lattice speed of the free stream (Mach 0.1, the solver's default): cells the air crosses per step. */
const CELLS_PER_STEP = 0.1 / Math.sqrt(3);
/** Times the air crosses the domain before a run is ended even if its drag still wanders (it is then recorded as not settled). */
const FLOW_THROUGHS = { coarse: 4, fine: 10 } as const;

/** Step limit of a case with its own domain and grid; null for the others (the solver's default limit applies). */
export function stepLimit(flowCase: FlowCase): number | null {
  const { domain, cellsPerReferenceLength, reference } = flowCase;
  if (domain.box === undefined || cellsPerReferenceLength === undefined) return null;
  const cellsAlong = ((domain.box.max[0] - domain.box.min[0]) * cellsPerReferenceLength) / reference.lengthM;
  return Math.ceil(((isCoarse(flowCase) ? FLOW_THROUGHS.coarse : FLOW_THROUGHS.fine) * cellsAlong) / CELLS_PER_STEP);
}

/** `cfd_solve gridStudy` halves the grid twice, down to 8 cells per length: a multiple of 4, from 32 (as every named quality is). */
export function allowsGridStudy({ cellsPerReferenceLength }: FlowCase): boolean {
  return cellsPerReferenceLength === undefined || (cellsPerReferenceLength >= 32 && cellsPerReferenceLength % 4 === 0);
}

export function isCoarse({ cellsPerReferenceLength }: FlowCase): boolean {
  return cellsPerReferenceLength !== undefined && cellsPerReferenceLength < TRUSTED_CELLS_PER_LENGTH;
}
