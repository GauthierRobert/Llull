import { commandCatalog } from '@core/commands/schema';
import { copyObjectsWithRelationships } from './commands/copyObjects';
import { mirrorObjects } from './commands/mirrorObjects';
import { releaseCopyLinks } from './commands/releaseCopyLinks';

/** Commands of the `copy` plugin (toolset `coordination`). */
export const copyCatalog = commandCatalog(copyObjectsWithRelationships, mirrorObjects, releaseCopyLinks);
