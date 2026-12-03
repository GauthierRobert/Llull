/** Builds the grid table rows of a document (mm) in a fixed order: axes, planes, radial grids with their angles then radii. */

import type { CadDocument } from '@core/model/types';
import { toMm } from '@core/model/units';
import type { GridElement } from '@aec/building/types';
import { getBuilding } from '../../../building/model';
import { own, ownValues } from '../../shared/own';
import { getCoordinates } from '../model';
import { guardedText, type GridCell } from './gridTable';

export interface GridCounts {
  readonly axes: number;
  readonly planes: number;
  readonly radialGrids: number;
}

/** The table rows (one array per row, columns as GRID_COLUMNS) and what they hold. */
export function gridRows(doc: CadDocument): { readonly rows: GridCell[][]; readonly counts: GridCounts } {
  const building = getBuilding(doc);
  const slice = getCoordinates(doc);
  const rows: GridCell[][] = [];
  const axes = Object.values(building.elements).filter((element): element is GridElement => element.category === 'grid');
  for (const axis of axes)
    rows.push([
      'axis',
      guardedText(axis.mark),
      null,
      toMm(doc, axis.start[0]),
      toMm(doc, axis.start[1]),
      toMm(doc, axis.end[0]),
      toMm(doc, axis.end[1]),
      null,
      null,
    ]);
  const systemName = (id: string | undefined): string | null => {
    const system = id === undefined ? undefined : own(slice.systems, id);
    return system === undefined ? null : guardedText(system.name);
  };
  const planes = ownValues(slice.planes, slice.planeOrder);
  for (const plane of planes)
    rows.push(['plane', guardedText(plane.name), null, null, null, null, null, plane.elevationMm, systemName(plane.system)]);
  const grids = ownValues(slice.grids, slice.gridOrder);
  for (const grid of grids) {
    rows.push(['radial', guardedText(grid.name), null, grid.centre[0], grid.centre[1], null, null, null, systemName(grid.system)]);
    grid.anglesDeg.forEach((angle, index) =>
      rows.push(['angle', guardedText(grid.name), guardedText(grid.labels?.[index] ?? ''), null, null, null, null, angle, null]),
    );
    for (const radius of grid.radiiMm) rows.push(['radius', guardedText(grid.name), null, null, null, null, null, radius, null]);
  }
  return { rows, counts: { axes: axes.length, planes: planes.length, radialGrids: grids.length } };
}
