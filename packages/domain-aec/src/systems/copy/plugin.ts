/** Copy plugin (TR-SVC-15 / TR-S3P-16, gap 12 S3P-M10), toolset `coordination`: `copy_objects_with_relationships` and `mirror_objects` over the registry of copy behaviours each area contributes. */

import type { CadPlugin } from '@core/plugins/plugin';
import { copyCatalog } from './catalog';
import { equipmentCopy } from './behaviours/equipment';
import { elementsCopy } from './behaviours/elements';
import { lineCopy, runCopy } from './behaviours/piping';
import { spaceCopy } from './behaviours/spaces';
import { exRatingCopy, fireproofingCopy, provisionCopy, steelConnectionCopy } from './behaviours/structure';
import { supportCopy, trapezeCopy } from './behaviours/supports';
import { registerCopyBehaviour } from './registry';

export const copyPlugin: CadPlugin = {
  name: 'copy',
  toolset: 'coordination',
  commands: copyCatalog,
  onInstall: () => {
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
      provisionCopy,
    ])
      registerCopyBehaviour(behaviour);
  },
};
