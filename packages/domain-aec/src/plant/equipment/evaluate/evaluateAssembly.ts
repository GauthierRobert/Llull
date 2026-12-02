/** Derived geometry of an envelope assembly (S3P-M8 air cooler, fired heater, compressor, skid, imported shape): one box or cylinder per part plus the nozzles. */

import type { CylinderEntity, Entity, MeshSolidEntity } from '@core/model/types';
import type { BuildingLevel, EquipmentElement } from '@aec/building/types';
import { base } from '../../../building/evaluate/entities';
import { toWorld } from '../geometry/ports';
import type { AssemblyTemplate } from '../plantData';
import { evaluateNozzles, rotationToward } from './evaluateNozzles';
import { supportBox } from './revolutionPart';

export function evaluateAssembly(element: EquipmentElement, level: BuildingLevel, template: AssemblyTemplate): Entity[] {
  const parts = template.parts
    .filter((part) => part.envelope !== true)
    .map((part): Entity => {
      if (part.shape === 'box') return supportBox(element, level, part.part, `${part.label} ${element.mark}`, part.center, part.size);
      const cylinder: CylinderEntity = {
        ...base(
          element,
          { part: part.part, label: `${part.label} ${element.mark}` },
          toWorld(element, level, part.center),
          part.axis === 'x' ? rotationToward([Math.cos(element.angle), Math.sin(element.angle), 0]) : [0, 0, element.angle],
          '#7d8a96',
        ),
        kind: 'cylinder',
        radius: part.axis === 'x' ? part.size[1] / 2 : part.size[0] / 2,
        height: part.axis === 'x' ? part.size[0] : part.size[2],
      };
      return cylinder;
    });
  return [...parts, ...meshBody(element, level, template), ...evaluateNozzles(element, level)];
}

/** The imported surface as one world-space mesh entity (`<element>:mesh`), read-only like every derived body. */
function meshBody(element: EquipmentElement, level: BuildingLevel, template: AssemblyTemplate): Entity[] {
  if (template.mesh === undefined) return [];
  const positions: number[] = [];
  for (let k = 0; k + 2 < template.mesh.positions.length; k += 3) {
    const world = toWorld(element, level, [
      template.mesh.positions[k] as number,
      template.mesh.positions[k + 1] as number,
      template.mesh.positions[k + 2] as number,
    ]);
    positions.push(world[0], world[1], world[2]);
  }
  const body: MeshSolidEntity = {
    ...base(element, { part: 'mesh', label: `Imported body ${element.mark}` }, [0, 0, 0], [0, 0, 0], '#c27c2c'),
    kind: 'mesh',
    mesh: { positions, indices: [...template.mesh.indices] },
  };
  return [body];
}
