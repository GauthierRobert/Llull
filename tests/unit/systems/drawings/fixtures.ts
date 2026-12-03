/** Shared scene of the drawings suites: two pumps and a drum, a grid, two drawing volumes (A: x -1000..4000, B: x 4000..9000). */

import type { CadDocument } from '@core/model/types';
import { createEmptyDocument } from '@core/model/types';
import { apply, data } from '../../../helpers/commandAssertions';

const VOLUME_A = { min: [-1000, -1000, 0], max: [4000, 5000, 6000] };
const VOLUME_B = { min: [4000, -1000, 0], max: [9000, 5000, 9000] };

export function scene(): CadDocument {
  let doc = createEmptyDocument();
  doc = apply(doc, 'add_equipment', { name: 'Feed pump', mark: 'P-101', location: [0, 0], size: [1200, 600, 800], weight: 650 });
  doc = apply(doc, 'add_equipment', { name: 'Spare pump', mark: 'P-102', location: [2400, 1000], size: [1200, 600, 800], weight: 650 });
  doc = apply(doc, 'add_equipment', { name: 'Feed drum', mark: 'V-101', location: [7000, 3000], size: [1600, 1600, 4000], weight: 2400 });
  doc = apply(doc, 'add_grid_line', { start: [-500, -1000], end: [-500, 5000], label: 'A' });
  doc = apply(doc, 'add_grid_line', { start: [3000, -1000], end: [3000, 5000], label: 'B' });
  doc = apply(doc, 'add_grid_line', { start: [-1000, 2000], end: [9000, 2000], label: '1' });
  doc = apply(doc, 'define_space', { name: 'AREA-A', kind: 'drawing_volume', box: VOLUME_A });
  return apply(doc, 'define_space', { name: 'AREA-B', kind: 'drawing_volume', box: VOLUME_B });
}

/** The scene with the equipment style `equip` (tag label, grid dimensions, elevations) defined. */
export function styled(): CadDocument {
  return apply(scene(), 'define_view_style', {
    id: 'equip',
    rules: [
      {
        filter: { kinds: ['equipment'] },
        graphic: { outline: true },
        label: ['{tag}', '{name}'],
        dimension: { to: 'grid', elevations: true },
      },
    ],
  });
}

export interface DrawingRow {
  id: string;
  name: string;
  source: string;
  views: string[];
  scale: number;
  revision: number;
  contentHash: string;
  svgSha256: string;
  objects: number;
  labels: string[];
  keyPlanVolumes: number;
  fits: boolean;
}

export const create = (doc: CadDocument, params: Record<string, unknown>): { doc: CadDocument; rows: DrawingRow[] } => ({
  doc: apply(doc, 'create_volume_drawings', params),
  rows: data<{ drawings: DrawingRow[] }>(doc, 'create_volume_drawings', params).drawings,
});

export const drawingOf = (doc: CadDocument, id: string): NonNullable<NonNullable<CadDocument['systems']>['drawings']>['drawings'][string] =>
  doc.systems?.drawings?.drawings[id] as never;
