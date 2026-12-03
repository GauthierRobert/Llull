import { commandCatalog } from '@core/commands/schema';
import { objectRelationships } from './commands/objectRelationships';

/** Commands of the `relationships` plugin (toolset `coordination`). */
export const relationshipsCatalog = commandCatalog(objectRelationships);
