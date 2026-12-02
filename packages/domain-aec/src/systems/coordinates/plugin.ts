/**
 * Coordinates plugin (gap 12 S3P-M6, FR-S3P-25 / 26, TR-S3P-09), toolset `coordinates`, slice `doc.systems.coordinates`: named local coordinate systems
 * (origin + rotation about Z), conversion of positions, elevation planes and radial grids with placement by grid intersection.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { coordinatesCatalog } from './catalog';
import { coordinatesErrors } from './validate';

const coordinatesDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? coordinatesErrors(systems['coordinates']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const coordinatesPlugin: CadPlugin = {
  name: 'coordinates',
  toolset: 'coordinates',
  commands: coordinatesCatalog,
  document: coordinatesDocument,
};
