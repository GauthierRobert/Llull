/**
 * Equipment foundations plugin (gap 12 S3P-M8, FR-S3P-15, TR-S3P-06), toolset `plant_equipment`, slice `doc.systems.foundations`: block, pedestal and octagon foundations
 * keyed on the equipment id, re-derived (body, anchor bolts, volumes, mass ratio) when the equipment moves or changes; clash body, IfcFooting and takeoff lines.
 */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { addEquipmentFoundation } from './addEquipmentFoundation';
import { checkAnchorBolts } from './checkAnchorBolts';
import { foundationClashBodies } from './clashBodies';
import { foundationsDerivationGuard, foundationsDocument } from './document';

export const equipmentFoundationsPlugin: CadPlugin = {
  name: 'equipmentFoundations',
  toolset: 'plant_equipment',
  commands: commandCatalog(addEquipmentFoundation, checkAnchorBolts),
  guards: [foundationsDerivationGuard],
  document: foundationsDocument,
  onInstall: () => registerClashSource(foundationClashBodies),
};
