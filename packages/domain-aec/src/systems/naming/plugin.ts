/** Naming plugin (systems 03 SVC TR-SVC-14, gap 12 S3P-REF-05), toolset `coordination`, slice `doc.systems.naming`: tag grammars and the naming rule of each object class. */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { namingCatalog } from './catalog';
import { registerBuiltinTagTargets } from './targetsBuiltin';
import { namingErrors } from './validate';

const namingDocument: DocumentExtension = {
  validate: (raw) => namingErrors(isRecord(raw['systems']) ? raw['systems']['naming'] : undefined),
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
};

export const namingPlugin: CadPlugin = {
  name: 'naming',
  toolset: 'coordination',
  commands: namingCatalog,
  document: namingDocument,
  onInstall: registerBuiltinTagTargets,
};
