/**
 * Construction plugin (gap 12 S3P-M11, FR-S3P-42 / FR-SVC-28): work areas and packages (CWA / CWP / EWP / IWP) as document data, the quantities per package and
 * the check that every installable object is in exactly one IWP. Toolset `coordination`, slice `doc.systems.construction`.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { registerTodoProvider } from '../coordination/todoProviders';
import { constructionCatalog } from './catalog';
import { constructionEntityProperties } from './properties';
import { constructionTodoProvider } from './todoProvider';
import { constructionErrors } from './validate';

const constructionDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? constructionErrors(systems['construction']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const constructionPlugin: CadPlugin = {
  name: 'construction',
  toolset: 'coordination',
  commands: constructionCatalog,
  document: constructionDocument,
  entityProperties: constructionEntityProperties,
  onInstall: () => registerTodoProvider(constructionTodoProvider),
};
