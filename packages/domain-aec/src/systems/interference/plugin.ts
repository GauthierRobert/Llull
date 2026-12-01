/**
 * Interference plugin (gap 12 S3P-M2, FR-S3P-32..34 / FR-SVC-21, 22), toolset `review`, slice `doc.systems.interference`: aspect settings, stored
 * records reconciled across runs with a required action, and the local check after an edit (`reconcile`).
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { interferenceCatalog } from './catalog';
import { reconcileLocalInterference } from './localCheck';
import { interferenceSliceErrors } from './validate';
import { registerTodoProvider } from '../coordination/todoProviders';
import { interferenceTodoProvider } from './todoProvider';

const interferenceDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? interferenceSliceErrors(systems['interference']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
  reconcile: reconcileLocalInterference,
};

export const interferencePlugin: CadPlugin = {
  name: 'interference',
  toolset: 'review',
  commands: interferenceCatalog,
  document: interferenceDocument,
  onInstall: () => registerTodoProvider(interferenceTodoProvider),
};
