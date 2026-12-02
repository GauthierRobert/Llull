import { commandCatalog } from '@core/commands/schema';
import { copyObjectsWithRelationships } from './commands/copyObjects';
import { mirrorObjects } from './commands/mirrorObjects';

/** Commands of the `copy` plugin (toolset `coordination`). */
export const copyCatalog = commandCatalog(copyObjectsWithRelationships, mirrorObjects);
