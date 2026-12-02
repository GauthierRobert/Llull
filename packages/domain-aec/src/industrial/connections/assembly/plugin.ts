/**
 * Steel connections plugin (gap 12 S3P-M9, FR-S3P-48), toolset `building`, slice `doc.plant.steelConnections`: frame connections with end offsets and autoconnect by tolerance,
 * assembly connections by rule (shear clip, fin plate, gusset, splice, cope), member split at nodes. Extends the industrial steel home (members, base plates, moment connections).
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { steelConnectionsCatalog } from './catalog';
import { reconcileSteelConnections } from './reconcile';
import { steelConnectionsErrors } from './validate';

const steelConnectionsDocument: DocumentExtension = {
  validate: (raw) => {
    const plant = raw['plant'];
    return isRecord(plant) ? steelConnectionsErrors(plant['steelConnections']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
  reconcile: reconcileSteelConnections,
};

export const steelConnectionsPlugin: CadPlugin = {
  name: 'steelConnections',
  toolset: 'building',
  commands: steelConnectionsCatalog,
  document: steelConnectionsDocument,
};
