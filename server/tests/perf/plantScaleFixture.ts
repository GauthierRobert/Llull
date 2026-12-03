/**
 * The plant-scale synthetic document of the S3P-PRJ-09 gate: `objects` building elements laid on a regular grid: steel members, legacy pipes in lines and equipment boxes,
 * plus 200 drawing volumes with their volume drawings. Built by writing elements directly (the commands cost O(n) each); every object is real model data the
 * command layer reads (the same shape `add_steel_member` / `add_pipe_run` / `add_equipment` store).
 */
import { deserializeDocument, serializeDocument } from '@core/commands/persistence/serialization';
import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import type { BuildingElement } from '@aec/building/types';
import { apply } from '../../../tests/helpers/commandAssertions';

export const SCALE_VOLUMES = 200;

/** Spacing of the grid cells, mm: members 3 m long, pipes 400 mm, equipment 1 m, all clear of each other. */
const CELL_X = 6000;
const CELL_Y = 4000;
const COLUMNS = 400;

export function scalePlant(objects: number): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  const building = getBuilding(doc);
  const levelId = building.levelOrder[0] as string;
  const elements: Record<string, BuildingElement> = { ...building.elements };
  const order = [...building.elementOrder];
  const add = (element: BuildingElement): void => {
    elements[element.id] = element;
    order.push(element.id);
  };
  const members = Math.floor(objects * 0.5);
  const equipment = Math.floor(objects * 0.05);
  const pipes = objects - members - equipment;
  const lines = Math.max(1, Math.floor(pipes / 8));
  const cell = (index: number): { x: number; y: number } => ({ x: (index % COLUMNS) * CELL_X, y: Math.floor(index / COLUMNS) * CELL_Y });
  for (let index = 0; index < members; index += 1) {
    const { x, y } = cell(index);
    add({
      id: `member-${index}`,
      mark: `M${index}`,
      entityIds: [],
      category: 'member',
      levelId,
      role: index % 2 === 0 ? 'beam' : 'column',
      profile: 'IPE300',
      start: [x, y, 3000],
      end: [x + 3000, y, 3000],
      roll: 0,
      material: 'steel',
    } as BuildingElement);
  }
  for (let index = 0; index < pipes; index += 1) {
    const { x, y } = cell(index);
    add({
      id: `pipe-${index}`,
      mark: `P${index}`,
      entityIds: [],
      category: 'pipe',
      levelId,
      points: [
        [x, y + 1000, 1000],
        [x + 400, y + 1000, 1000],
        [x + 400, y + 1400, 1000],
      ],
      diameter: 114.3,
      service: 'water',
      material: 'steel',
      line: `L-${index % lines}`,
      dn: 100,
    } as BuildingElement);
  }
  for (let index = 0; index < equipment; index += 1) {
    const { x, y } = cell(index * 3);
    add({
      id: `equipment-${index}`,
      mark: `E-${index}`,
      entityIds: [],
      category: 'equipment',
      levelId,
      name: `Equipment ${index}`,
      location: [x + 1500, y + 2500],
      angle: 0,
      size: [1000, 800, 1200],
      clearance: 300,
      weight: 500,
    } as BuildingElement);
  }
  return { ...doc, building: { ...building, elements, elementOrder: order } };
}

/**
 * `scalePlant` plus 200 drawing volumes over its first rows and their volume drawings. The plant is saved and loaded once first: loading derives the display bodies of
 * every element, so the drawings are made on (and recorded against) the document as a user has it after opening it.
 */
export function scalePlantWithDrawings(objects: number): CadDocument {
  let doc = apply(deserializeDocument(serializeDocument(scalePlant(objects))), 'define_view_style', {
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
  for (let index = 0; index < SCALE_VOLUMES; index += 1)
    doc = apply(doc, 'define_space', {
      name: `VOL-${index}`,
      kind: 'drawing_volume',
      box: { min: [index * 100, -1000, 0], max: [index * 100 + 5000, 3000, 6000] },
    });
  return apply(doc, 'create_volume_drawings', {
    volume: Array.from({ length: SCALE_VOLUMES }, (_, index) => `VOL-${index}`),
    viewStyle: 'equip',
    paper: 'A3',
  });
}
