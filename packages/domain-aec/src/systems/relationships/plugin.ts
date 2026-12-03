/** Relationships plugin (TR-S3P-12, gap 12 S3P-MDL-03), toolset `coordination`: `object_relationships` over the registry of relationship providers each area contributes (no slice, nothing stored). */

import type { CadPlugin } from '@core/plugins/plugin';
import { relationshipsCatalog } from './catalog';
import { civilRelationships } from './providers/civil';
import { drawingsRelationships } from './providers/drawings';
import { equipmentRelationships } from './providers/equipment';
import { pipingRelationships } from './providers/piping';
import { servicesRelationships } from './providers/services';
import { spacesRelationships } from './providers/spaces';
import { structureRelationships } from './providers/structure';
import { registerRelationshipProvider } from './registry';

export const relationshipsPlugin: CadPlugin = {
  name: 'relationships',
  toolset: 'coordination',
  commands: relationshipsCatalog,
  onInstall: () => {
    for (const provider of [
      equipmentRelationships,
      pipingRelationships,
      structureRelationships,
      spacesRelationships,
      servicesRelationships,
      drawingsRelationships,
      civilRelationships,
    ])
      registerRelationshipProvider(provider);
  },
};
