/**
 * Drawings plugin (gap 12 S3P-M7, FR-S3P-35..39, FR-SVC-26, TR-S3P-15), toolset `drawings`, slice `doc.systems.drawings`: view styles (delivered + defined), label rules, drawings by
 * volume or query with plan / section / elevation / detail views, key plan and report tables, out-of-date tracking by content hash, update with revision clouds, SVG / DXF export.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { registerIntegrityProvider } from '../coordination/integrity/providers';
import { registerTodoProvider } from '../coordination/todoProviders';
import { drawingsCatalog } from './catalog';
import { dangling } from './findings';
import { drawingsTodoProvider } from './todoProvider';
import { drawingsErrors } from './validate';

const drawingsDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? drawingsErrors(systems['drawings']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const drawingsPlugin: CadPlugin = {
  name: 'drawings',
  toolset: 'drawings',
  commands: drawingsCatalog,
  document: drawingsDocument,
  onInstall: () => {
    registerTodoProvider(drawingsTodoProvider);
    registerIntegrityProvider('drawings', (doc) =>
      dangling(doc).map((record) => ({
        code: 'INT_DANGLING_HOST' as const,
        objectIds: [record.id],
        message: `drawing ${record.name} (${record.id}): its ${record.source.kind === 'volume' ? 'volume' : 'object'} no longer exists (delete_drawings removes it)`,
      })),
    );
  },
};
