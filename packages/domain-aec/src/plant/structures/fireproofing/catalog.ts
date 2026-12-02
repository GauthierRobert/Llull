import { commandCatalog } from '@core/commands/schema';
import { addFireproofing } from './addFireproofing';
import { fireproofingTakeoff } from './fireproofingTakeoff';
import { removeFireproofing } from './removeFireproofing';

/** Commands of the `fireproofing` plugin (toolset `plant_structures`). */
export const fireproofingCatalog = commandCatalog(addFireproofing, fireproofingTakeoff, removeFireproofing);
