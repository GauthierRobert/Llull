/** Registered commands of the plant equipment plugin (plant 03 EQP). */

import { commandCatalog } from '@core/commands/schema';
import { addAirCooler } from './templates/addAirCooler';
import { addDesignedEquipment } from './templates/addDesignedEquipment';
import { addCompressor } from './templates/addCompressor';
import { addEquipmentFromShape } from './templates/addEquipmentFromShape';
import { addFilterVessel } from './templates/addFilterVessel';
import { addFiredHeater } from './templates/addFiredHeater';
import { addSkid } from './templates/addSkid';
import { addProcessColumn } from './commands/addProcessColumn';
import { addHeatExchanger } from './commands/addHeatExchanger';
import { addPump } from './commands/addPump';
import { addStorageTank } from './commands/addStorageTank';
import { addVessel } from './commands/addVessel';
import { checkEquipment } from './commands/checkEquipment';
import { equipmentCog } from './commands/equipmentCog';
import { equipmentDatasheet } from './commands/equipmentDatasheet';
import { equipmentWeights } from './commands/equipmentWeights';
import { equipmentPortsQuery } from './commands/equipmentPortsQuery';
import { nozzleReinforcement } from './commands/nozzleReinforcement';
import { addNozzle, deleteNozzle, updateNozzle } from './commands/nozzles';
import { tankShellThickness } from './commands/tankShellThickness';
import { updateEquipmentParameters } from './commands/updateEquipmentParameters';
import { renameElementTag } from './commands/renameElementTag';
import { renameEquipmentTag } from './commands/renameEquipmentTag';
import { vesselThickness } from './commands/vesselThickness';
import { vesselVolume } from './commands/vesselVolume';

export const equipmentCatalog = commandCatalog(
  addVessel,
  addProcessColumn,
  addHeatExchanger,
  addStorageTank,
  addPump,
  addAirCooler,
  addFiredHeater,
  addCompressor,
  addFilterVessel,
  addSkid,
  addEquipmentFromShape,
  addDesignedEquipment,
  addNozzle,
  updateNozzle,
  deleteNozzle,
  equipmentPortsQuery,
  updateEquipmentParameters,
  renameEquipmentTag,
  renameElementTag,
  vesselVolume,
  vesselThickness,
  nozzleReinforcement,
  tankShellThickness,
  equipmentWeights,
  equipmentCog,
  checkEquipment,
  equipmentDatasheet,
);
