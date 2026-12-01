import { commandCatalog } from '@core/commands/schema';
import { runInterferenceCheck } from './commands/runInterferenceCheck';
import { setInterferenceAspects } from './commands/setInterferenceAspects';
import { setInterferenceStatus } from './commands/setInterferenceStatus';

/** Commands of the `interference` plugin (toolset `review`). */
export const interferenceCatalog = commandCatalog(setInterferenceAspects, runInterferenceCheck, setInterferenceStatus);
