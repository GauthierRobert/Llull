import { commandCatalog } from '@core/commands/schema';
import { assignWorkPackage } from './commands/assignWorkPackage';
import { defineWorkPackage } from './commands/defineWorkPackage';
import { deleteWorkPackage } from './commands/deleteWorkPackage';
import { workPackageReport } from './commands/workPackageReport';

/** Commands of the `construction` plugin (toolset `coordination`). */
export const constructionCatalog = commandCatalog(defineWorkPackage, assignWorkPackage, deleteWorkPackage, workPackageReport);
