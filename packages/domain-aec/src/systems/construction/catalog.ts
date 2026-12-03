import { commandCatalog } from '@core/commands/schema';
import { assignWorkPackage } from './commands/assignWorkPackage';
import { defineWorkPackage } from './commands/defineWorkPackage';
import { deleteWorkPackage } from './commands/deleteWorkPackage';
import { generateWorkPackages } from './commands/generateWorkPackages';
import { setInstallationProgress } from './commands/setInstallationProgress';
import { setWorkPackageSchedule } from './commands/setWorkPackageSchedule';
import { workPackageReport } from './commands/workPackageReport';
import { workspaceHierarchy } from './commands/workspaceHierarchy';

/** Commands of the `construction` plugin (toolset `coordination`). */
export const constructionCatalog = commandCatalog(
  defineWorkPackage,
  assignWorkPackage,
  deleteWorkPackage,
  setWorkPackageSchedule,
  setInstallationProgress,
  generateWorkPackages,
  workPackageReport,
  workspaceHierarchy,
);
