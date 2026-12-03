/** The PHY-16 PRC additive-build and sheet-bend commands (plugin `cae`, toolset `analysis`). */

import { commandCatalog } from '@core/commands/schema';
import { amCalibrationStep } from './calibrationCommand';
import { feSpringbackReport } from './feSpringbackCommand';
import { checkProcess } from './checkProcessCommand';
import { springbackCompensation } from './compensationCommand';
import { checkAmOverhang } from './overhangCommand';
import { processReport } from './reportCommand';
import { addReleaseStep } from './releaseCommand';
import { amBuildSetup } from './setup';
import { springbackCalc } from './springbackCommand';
import { setInherentStrain } from './strainCommand';

export const processCommands = commandCatalog(
  amBuildSetup,
  setInherentStrain,
  addReleaseStep,
  springbackCalc,
  springbackCompensation,
  feSpringbackReport,
  checkProcess,
  checkAmOverhang,
  processReport,
  amCalibrationStep,
);
