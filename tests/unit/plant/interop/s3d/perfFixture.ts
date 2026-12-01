/** The 20 000-object synthetic plant of the S3D perf budget (TECHNICAL_SPEC §9): 5 000 steel members and 15 000 legacy pipes in 2 000 lines. */

import { createEmptyDocument, type CadDocument } from '@core/model/types';
import { getBuilding } from '@aec/building/model';
import type { BuildingElement } from '@aec/building/types';
import { apply } from '../../../../helpers/commandAssertions';

const PERF_MEMBERS = 5000;
const PERF_PIPES = 15000;
export const PERF_LINES = 2000;

export function perfPlant(): CadDocument {
  let doc = apply(createEmptyDocument(), 'set_units', { units: 'mm' });
  doc = apply(doc, 'add_level', { name: 'Grade', elevation: 0, height: 6000 });
  doc = apply(doc, 'set_s3d_profile', { profile: {} });
  const building = getBuilding(doc);
  const levelId = building.levelOrder[0] as string;
  const elements: Record<string, BuildingElement> = { ...building.elements };
  const order = [...building.elementOrder];
  const add = (element: BuildingElement): void => {
    elements[element.id] = element;
    order.push(element.id);
  };
  for (let index = 0; index < PERF_MEMBERS; index += 1) {
    const y = (index % 100) * 1000;
    const x = Math.floor(index / 100) * 4000;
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
  for (let index = 0; index < PERF_PIPES; index += 1) {
    const line = index % PERF_LINES;
    const x = (index % 150) * 500;
    const y = Math.floor(index / 150) * 700;
    add({
      id: `pipe-${index}`,
      mark: `P${index}`,
      entityIds: [],
      category: 'pipe',
      levelId,
      points: [
        [x, y, 1000],
        [x + 400, y, 1000],
        [x + 400, y + 400, 1000],
      ],
      diameter: 114.3,
      service: 'water',
      material: 'steel',
      line: `L-${line}`,
      dn: 100,
    } as BuildingElement);
  }
  return { ...doc, building: { ...building, elements, elementOrder: order } };
}
