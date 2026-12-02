/** Equipment placement plugin (gap 12 S3P-EQP-10), toolset `plant_equipment`, slice `doc.systems.placement`: equipment placed relative to a grid intersection, a steel member, another equipment or a port, re-evaluated when the reference moves. */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { placementDocument } from './document';
import { placeEquipmentRelative, releasePlacementConstraint } from './placeEquipmentRelative';

export const equipmentPlacementPlugin: CadPlugin = {
  name: 'equipmentPlacement',
  toolset: 'plant_equipment',
  commands: commandCatalog(placeEquipmentRelative, releasePlacementConstraint),
  document: placementDocument,
};
