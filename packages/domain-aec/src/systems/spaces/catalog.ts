import { commandCatalog } from '@core/commands/schema';
import { attachSpace } from './commands/attachSpace';
import { checkHazardousAreas, checkSpaces } from './commands/checkSpaces';
import { defineSpace } from './commands/defineSpace';
import { deleteSpace } from './commands/deleteSpace';
import { setExRating } from './commands/setExRating';
import { spaceContents } from './commands/spaceContents';

/** Commands of the `spaces` plugin (toolset `spaces`). */
export const spacesCatalog = commandCatalog(
  defineSpace,
  attachSpace,
  deleteSpace,
  spaceContents,
  checkSpaces,
  setExRating,
  checkHazardousAreas,
);
