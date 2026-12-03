/** Combined footings, plinths and grout beds (S3P-STR-17): the column group of a pad, its plan size and the derived feet. */

import type { CadDocument, Vec2 } from '@core/model/types';
import type { BuildingModel, FootingElement } from '@aec/building/types';
import { fromMm } from '@core/model/units';
import { distance } from '@lib/polygon';
import { maxOf, minOf } from '@lib/arrayExtrema';
import { findProfile } from '../../steel/profiles';
import { memberCentreScaled } from '../../steel/cardinal';
import { withElement } from '../../building/model';

/** Bounds shared by add_footing and the load validation. */
export const FOOTING_COLUMNS_MAX = 64;

interface ColumnFoot {
  readonly id: string;
  readonly foot: Vec2;
  /** Half extents of the column footprint along X / Y (a steel section at roll 0 has its depth along X), document units. */
  readonly halfX: number;
  readonly halfY: number;
}

/** Foot position and footprint of a steel column or a concrete column element, or null for anything else. */
function columnFootOf(building: BuildingModel, id: string, millimetre: number): ColumnFoot | null {
  const element = building.elements[id];
  if (element?.category === 'column')
    return {
      id,
      foot: element.location,
      halfX: element.width / 2,
      halfY: (element.shape === 'circular' ? element.width : element.depth) / 2,
    };
  if (element?.category !== 'member' || element.role !== 'column') return null;
  const profile = findProfile(element.profile);
  if (profile === undefined) return null;
  const centre = memberCentreScaled(millimetre, element);
  const lower = centre.start[2] <= centre.end[2] ? centre.start : centre.end;
  const turned = Math.abs(Math.sin(element.roll)) > Math.SQRT1_2;
  const [h, b] = [profile.h * millimetre, profile.b * millimetre];
  return { id, foot: [lower[0], lower[1]], halfX: (turned ? b : h) / 2, halfY: (turned ? h : b) / 2 };
}

/** The columns of `levelId` whose foot is within `tolerance` of `location`. */
export function columnsAt(building: BuildingModel, levelId: string, location: Vec2, tolerance: number, millimetre: number): ColumnFoot[] {
  return Object.values(building.elements).flatMap((element) => {
    if (!('levelId' in element) || element.levelId !== levelId) return [];
    const column = columnFootOf(building, element.id, millimetre);
    return column !== null && distance(column.foot, location) <= tolerance ? [column] : [];
  });
}

/** The plan of a pad carrying `columnIds`: the column footprints' bounding box + `edge` on every side (columns that are gone are left out); null when none is left. */
export function groupPlan(
  building: BuildingModel,
  columnIds: ReadonlyArray<string>,
  edge: number,
  millimetre: number,
): { columns: ColumnFoot[]; location: Vec2; width: number; length: number } | null {
  const columns = columnIds.flatMap((id) => {
    const column = columnFootOf(building, id, millimetre);
    return column === null ? [] : [column];
  });
  if (columns.length === 0) return null;
  const xs = columns.flatMap((column) => [column.foot[0] - column.halfX, column.foot[0] + column.halfX]);
  const ys = columns.flatMap((column) => [column.foot[1] - column.halfY, column.foot[1] + column.halfY]);
  const [x0, x1, y0, y1] = [minOf(xs) - edge, maxOf(xs) + edge, minOf(ys) - edge, maxOf(ys) + edge];
  return { columns, location: [(x0 + x1) / 2, (y0 + y1) / 2], width: x1 - x0, length: y1 - y0 };
}

/** The plan positions of the column feet a footing carries (its own location for a single pad). */
export const footingFeet = (footing: Pick<FootingElement, 'location' | 'combined'>): ReadonlyArray<Vec2> =>
  footing.combined?.feet ?? [footing.location];

const sameNumbers = (a: ReadonlyArray<number>, b: ReadonlyArray<number>): boolean =>
  a.length === b.length && a.every((value, index) => value === b[index]);

/**
 * Re-derives the plan of every combined footing from its columns (the building is returned unchanged when nothing moved).
 * @invariant a column that is gone leaves the group; a group with no column left keeps its last plan
 */
export function rederiveCombinedFootings(doc: Pick<CadDocument, 'units'>, building: BuildingModel): BuildingModel {
  let next = building;
  for (const footing of Object.values(building.elements)) {
    if (footing.category !== 'footing' || footing.combined === undefined) continue;
    const plan = groupPlan(building, footing.combined.columnIds, footing.combined.edge, fromMm(doc, 1));
    if (plan === null) continue;
    const feet = plan.columns.map((column) => column.foot);
    const stored = [...footing.location, footing.width, footing.length, ...footing.combined.feet.flat()];
    if (
      sameNumbers(stored, [...plan.location, plan.width, plan.length, ...feet.flat()]) &&
      footing.combined.columnIds.length === plan.columns.length
    )
      continue;
    next = withElement(next, {
      ...footing,
      location: plan.location,
      width: plan.width,
      length: plan.length,
      combined: { columnIds: plan.columns.map((column) => column.id), edge: footing.combined.edge, feet },
    });
  }
  return next;
}

/** The default plinth / grout plan size over `columns`: the largest footprint + 2 x `margin` (500 x 500 mm without a known column), document units. */
export function defaultPlinthSize(
  columns: ReadonlyArray<ColumnFoot>,
  margin: number,
  millimetre: number,
): { width: number; length: number } {
  if (columns.length === 0) return { width: 500 * millimetre, length: 500 * millimetre };
  return {
    width: maxOf(columns.map((column) => column.halfX * 2)) + 2 * margin,
    length: maxOf(columns.map((column) => column.halfY * 2)) + 2 * margin,
  };
}

/**
 * A pad `updated` by design_footings (new width / length) as a combined footing keeps its plan derivable: the larger growth becomes the edge of the column group (both axes), so
 * the next re-derivation from the columns gives the designed size instead of reverting it. Single pads pass through unchanged.
 */
export function keepCombinedPlan(updated: FootingElement, previous: FootingElement): FootingElement {
  if (previous.combined === undefined) return updated;
  const growth = Math.max(updated.width - previous.width, updated.length - previous.length) / 2;
  const edge = Math.max(0, previous.combined.edge + growth);
  const delta = edge - previous.combined.edge;
  return { ...updated, width: previous.width + 2 * delta, length: previous.length + 2 * delta, combined: { ...previous.combined, edge } };
}
