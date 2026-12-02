/** Service ports plugin (gap 12 FR-S3P-16), toolset `plant_equipment`, slice `doc.systems.ports`: HVAC, cableway, conduit and foundation ports on equipment. */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { addEquipmentPort } from './addEquipmentPort';
import { servicePortErrors } from './validate';

export const servicePortsPlugin: CadPlugin = {
  name: 'servicePorts',
  toolset: 'plant_equipment',
  commands: commandCatalog(addEquipmentPort),
  document: {
    validate: (raw) => servicePortErrors(isRecord(raw['systems']) ? raw['systems']['ports'] : undefined),
    derivedEntityIds: () => new Set(),
    restore: (raw) => raw,
  },
};
