/**
 * Coordination plugin (gap 12 S3P-M1, systems 03 SVC): object approval status with the lock guard, the To Do List, the integrity check and repair.
 * Toolset `coordination`, slice `doc.systems.coordination`. Generic over every document: objects are entity ids or plant tags.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { coordinationCatalog } from './catalog';
import { disciplineGuard } from './disciplineGuard';
import { objectLockGuard } from './lockGuard';
import { registerBuiltinTodoProviders } from './todo/builtinProviders';
import { coordinationErrors } from './validate';

const coordinationDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? coordinationErrors(systems['coordination']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const coordinationPlugin: CadPlugin = {
  name: 'coordination',
  toolset: 'coordination',
  commands: coordinationCatalog,
  guards: [objectLockGuard, disciplineGuard],
  document: coordinationDocument,
  onInstall: registerBuiltinTodoProviders,
};
