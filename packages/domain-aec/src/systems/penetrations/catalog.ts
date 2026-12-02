import { commandCatalog } from '@core/commands/schema';
import { assignFirestop } from './commands/assignFirestop';
import { checkPenetrations } from './commands/checkPenetrations';
import { createOpeningsFromProvisions } from './commands/createOpenings';
import { findPenetrations } from './commands/findPenetrations';
import { removeProvision } from './commands/removeProvision';
import { requestProvision } from './commands/requestProvision';
import { setProvisionStatus } from './commands/setProvisionStatus';

/** Commands of the `penetrations` plugin (toolset `coordination`). */
export const penetrationsCatalog = commandCatalog(
  findPenetrations,
  requestProvision,
  setProvisionStatus,
  createOpeningsFromProvisions,
  assignFirestop,
  checkPenetrations,
  removeProvision,
);
