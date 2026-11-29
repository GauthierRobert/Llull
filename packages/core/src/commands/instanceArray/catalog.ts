/** Instance arrays: packed placements of a Component (plant 09 VIS-M8j, VIS1). */

import { commandCatalog } from '../schema';
import { addInstanceArray } from './addInstanceArray';
import { detachArrayInstances } from './detachArrayInstances';

export const instanceArrayCommands = commandCatalog(addInstanceArray, detachArrayInstances);
