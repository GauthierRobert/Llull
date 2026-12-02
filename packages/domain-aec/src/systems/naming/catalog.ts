import { commandCatalog } from '@core/commands/schema';
import { defineTagGrammar } from './commands/defineTagGrammar';
import { parseTag } from './commands/parseTag';
import { retagObjects } from './commands/retagObjects';

/** Commands of the `naming` plugin (toolset `coordination`). */
export const namingCatalog = commandCatalog(defineTagGrammar, parseTag, retagObjects);
