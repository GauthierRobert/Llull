import { commandCatalog } from '@core/commands/schema';
import { checkIntegrity } from './commands/checkIntegrity';
import { repairIntegrity } from './commands/repairIntegrity';
import { setActiveDiscipline } from './commands/setActiveDiscipline';
import { setDisciplineOwner } from './commands/setDisciplineOwner';
import { setObjectStatus } from './commands/setObjectStatus';
import { todoList } from './commands/todoList';

/** Commands of the `coordination` plugin (toolset `coordination`). */
export const coordinationCatalog = commandCatalog(
  setObjectStatus,
  setDisciplineOwner,
  setActiveDiscipline,
  todoList,
  checkIntegrity,
  repairIntegrity,
);
