/**
 * Fireproofing plugin (gap 12 S3P-M9, FR-S3P-17, TR-S3P-07), toolset `plant_structures`, slice `doc.plant.fireproofing`: box / contour passive fire protection
 * on steel members and vessel skirts / legs, quantities derived from the host (they join `quantity_takeoff` and the steel self-weight), IfcCovering export.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { fireproofingCatalog } from './catalog';
import { registerAspectSource } from '../../../systems/interference/aspectSources';
import { fireproofingAspectBodies } from './aspectBodies';
import { fireproofingEntityProperties } from './properties';
import { reconcileFireproofing } from './reconcile';
import { fireproofingErrors } from './validate';

const fireproofingDocument: DocumentExtension = {
  validate: (raw) => {
    const plant = raw['plant'];
    return isRecord(plant) ? fireproofingErrors(plant['fireproofing']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
  reconcile: reconcileFireproofing,
};

export const fireproofingPlugin: CadPlugin = {
  name: 'fireproofing',
  toolset: 'plant_structures',
  commands: fireproofingCatalog,
  document: fireproofingDocument,
  entityProperties: fireproofingEntityProperties,
  onInstall: () => registerAspectSource(fireproofingAspectBodies),
};
