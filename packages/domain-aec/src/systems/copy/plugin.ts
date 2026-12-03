/** Copy plugin (TR-SVC-15 / TR-S3P-16, gap 12 S3P-M10), toolset `coordination`: `copy_objects_with_relationships` and `mirror_objects` over the registry of copy behaviours each area contributes. */

import type { CadPlugin } from '@core/plugins/plugin';
import { copyCatalog } from './catalog';
import { equipmentCopy } from './behaviours/equipment';
import { elementsCopy } from './behaviours/elements';
import { lineCopy, runCopy } from './behaviours/piping';
import { cableCopy, containmentCopy, ductCopy } from './behaviours/services';
import { spaceCopy } from './behaviours/spaces';
import { exRatingCopy, fireproofingCopy, provisionCopy, steelConnectionCopy } from './behaviours/structure';
import { supportCopy, trapezeCopy } from './behaviours/supports';
import { copyDocument, copyLinkGuard } from './links';
import { registerCopyBehaviour } from './registry';
import { getCopy } from './model';
import { registerRelationshipProvider } from '../relationships/registry';
import { ownValues } from '../shared/own';

export const copyPlugin: CadPlugin = {
  name: 'copy',
  toolset: 'coordination',
  commands: copyCatalog,
  document: copyDocument,
  guards: [copyLinkGuard],
  onInstall: () => {
    registerRelationshipProvider({
      name: 'copyLinks',
      nodes: () => [],
      edges: (doc) =>
        ownValues(getCopy(doc).links, getCopy(doc).linkOrder).map((link) => ({
          child: link.replicaId,
          parent: link.sourceId,
          relation: 'replicaOf',
        })),
    });
    for (const behaviour of [
      equipmentCopy,
      elementsCopy,
      lineCopy,
      runCopy,
      supportCopy,
      trapezeCopy,
      steelConnectionCopy,
      fireproofingCopy,
      spaceCopy,
      exRatingCopy,
      ductCopy,
      containmentCopy,
      cableCopy,
      provisionCopy,
    ])
      registerCopyBehaviour(behaviour);
  },
};
