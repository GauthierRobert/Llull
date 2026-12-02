import { commandCatalog } from '@core/commands/schema';
import { addAssemblyConnections } from './addAssemblyConnections';
import { connectMembers } from './connectMembers';
import { steelConnectionTakeoff } from './connectionTakeoff';
import { splitMember } from './splitMember';

/** Commands of the `steelConnections` plugin (toolset `building`). */
export const steelConnectionsCatalog = commandCatalog(connectMembers, addAssemblyConnections, splitMember, steelConnectionTakeoff);
