/**
 * Routed lines no plant object stands for (plant 12 S3P F-01 / F-02): `create_pipeline` makes a line of `doc.plant.piping` that the reports list without
 * `assign_plant_object`. Each is seen as a read-only stand-in `PlantObject` (id = the routed line id, no hierarchy), never stored.
 */

import type { CadDocument } from '@core/model/types';
import { getPiping } from '../../piping/model';
import { PROCESS_LINE_CLASS } from '../lines';
import { getPlantData, type PlantObject } from '../model';
import { objectRegistry } from '../registry';

/** The routed lines of the document that no plant object claims, in creation order. */
export function unassignedLines(doc: CadDocument): PlantObject[] {
  const piping = getPiping(doc);
  if (piping.lineOrder.length === 0) return [];
  const claimed = objectRegistry(getPlantData(doc)).byTarget;
  return piping.lineOrder.flatMap((id) => {
    const line = piping.lines[id];
    if (line === undefined || claimed.has(`pipeLine:${id}`)) return [];
    return [
      {
        id,
        className: PROCESS_LINE_CLASS,
        hierarchyId: '',
        target: { kind: 'provider', provider: 'pipeLine', id },
        tagFields: {},
        tag: line.lineNumber,
        properties: { nominalSize: line.dn, fluidCode: line.service, spec: line.spec },
      } satisfies PlantObject,
    ];
  });
}
