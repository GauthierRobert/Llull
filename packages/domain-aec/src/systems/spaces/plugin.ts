/**
 * Spaces plugin (gap 12 S3P-M6, FR-S3P-22..24, TR-S3P-08), toolset `spaces`, slice `doc.systems.spaces`: named volumes (areas, keep-outs, maintenance / escape
 * spaces, hazardous areas) with membership rules, spaces attached to objects that follow them, keep-out / escape / Ex-rating checks.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { registerTodoProvider } from '../coordination/todoProviders';
import { spacesCatalog } from './catalog';
import { spacesTodoProviders } from './todoProvider';
import { spacesErrors } from './validate';

const spacesDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? spacesErrors(systems['spaces']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const spacesPlugin: CadPlugin = {
  name: 'spaces',
  toolset: 'spaces',
  commands: spacesCatalog,
  document: spacesDocument,
  onInstall: () => {
    for (const provider of spacesTodoProviders) registerTodoProvider(provider);
  },
};
