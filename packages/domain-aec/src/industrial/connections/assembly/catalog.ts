import { commandCatalog } from '@core/commands/schema';
import { addAssemblyConnections } from './addAssemblyConnections';
import { connectMembers } from './connectMembers';
import { steelConnectionTakeoff } from './connectionTakeoff';
import { removeSteelConnection } from './removeConnection';
import { splitMember, splitMembersAtNodes } from './splitMember';

/** Commands of the `steelConnections` plugin (toolset `building`). */
export const steelConnectionsCatalog = commandCatalog(
  connectMembers,
  addAssemblyConnections,
  splitMember,
  splitMembersAtNodes,
  removeSteelConnection,
  steelConnectionTakeoff,
);
