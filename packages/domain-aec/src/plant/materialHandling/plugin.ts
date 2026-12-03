/**
 * Material handling plugin (gap 12 S3P-CIV-03, B-ST5), toolset `plant_equipment`, slice `doc.systems.materialHandling`: belt conveyors (straight and curved sections, ISO / CEMA belt widths, troughing, idlers, pulleys, drive)
 * with the loaded cross-section capacity and the head discharge trajectory, and transfer chutes from a head to a receiving conveyor or point; derived bodies, clash bodies, IFC proxies and takeoff lines.
 */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { addBeltConveyor } from './addBeltConveyor';
import { addTransferChute } from './addTransferChute';
import { materialHandlingClashBodies } from './clashBodies';
import { checkConveyor } from './checkConveyor';
import { conveyorTrajectory } from './conveyorTrajectory';
import { deleteConveyor, deleteTransferChute } from './deleteConveyor';
import { materialHandlingDerivationGuard, materialHandlingDocument } from './document';

export const materialHandlingPlugin: CadPlugin = {
  name: 'materialHandling',
  toolset: 'plant_equipment',
  commands: commandCatalog(addBeltConveyor, checkConveyor, conveyorTrajectory, addTransferChute, deleteConveyor, deleteTransferChute),
  guards: [materialHandlingDerivationGuard],
  document: materialHandlingDocument,
  onInstall: () => registerClashSource(materialHandlingClashBodies),
};
