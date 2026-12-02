/** Derived geometry of an envelope assembly (S3P-M8 air cooler, fired heater, compressor, skid, imported shape): one box or cylinder per part plus the nozzles. */

import type { CylinderEntity, Entity } from '@core/model/types';
import type { BuildingLevel, EquipmentElement } from '@aec/building/types';
import { base } from '../../../building/evaluate/entities';
import { toWorld } from '../geometry/ports';
import type { AssemblyTemplate } from '../plantData';
import { evaluateNozzles } from './evaluateNozzles';
import { supportBox } from './revolutionPart';

export function evaluateAssembly(element: EquipmentElement, level: BuildingLevel, template: AssemblyTemplate): Entity[] {
  const parts = template.parts.map((part): Entity => {
    if (part.shape === 'box') return supportBox(element, level, part.part, `${part.label} ${element.mark}`, part.center, part.size);
    const cylinder: CylinderEntity = {
      ...base(
        element,
        { part: part.part, label: `${part.label} ${element.mark}` },
        toWorld(element, level, part.center),
        [0, 0, element.angle],
        '#7d8a96',
      ),
      kind: 'cylinder',
      radius: part.size[0] / 2,
      height: part.size[2],
    };
    return cylinder;
  });
  return [...parts, ...evaluateNozzles(element, level)];
}
