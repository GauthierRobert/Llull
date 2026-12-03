/**
 * Plant piping plugin (plant 02 RTE): tie-in ports, pipe lines and runs in `doc.plant.piping`, spec-driven `route_pipe` / `piping_takeoff` (derived
 * parts, joints and display entities), valves / reducers / branches, `check_piping`, `piping_connectivity`, the auto-router (`route_problem`,
 * `auto_route_pipe`, `auto_route_lines` (several lines, automatic order), `route_lines_order`; native search through the `auto_route` transport in server/), V1 part 2: `set_heat_tracing`, `line_heat_loss`, `export_pipe_step`; supports on runs
 * (add_pipe_support runId; the support carrier lookup is industrial/piping/pipeCarrier.ts), toolset `piping`.
 */

import type { CadPlugin } from '@core/plugins/plugin';
import { commandCatalog } from '@core/commands/schema';
import { addTieInPoint } from './commands/tieIn';
import { addPipeTap } from './commands/addPipeTap';
import { sizeReinforcingPad } from './commands/sizeReinforcingPad';
import { deletePipeTap, updatePipeTap } from './commands/editPipeTap';
import { createPipeline } from './commands/pipeline';
import { autoRoutePipe, routeProblem } from './commands/autoRoute';
import { autoRouteLines, routeLinesOrder } from './commands/autoRouteLines';
import { convertPipeRun } from './commands/convertPipeRun';
import { setRunEndCap } from './commands/capRunEnd';
import { deletePipeRun } from './commands/deleteRun';
import { editRoute } from './commands/editRoute';
import { exportPipeStep } from './commands/exportPipeStep';
import { setHeatTracing } from './commands/heatTracing';
import { lineHeatLoss } from './commands/lineHeatLoss';
import { routePipe } from './commands/routePipe';
import { addBranch } from './commands/addBranch';
import { checkPiping } from './commands/checkPiping';
import { insertInlineComponent, moveInlineComponent, removeInlineComponent } from './commands/inlineComponents';
import { pipingConnectivity } from './commands/pipingConnectivity';
import { setPipeLineNumber } from './commands/setPipeLineNumber';
import { setPipingSettings } from './commands/pipingSettings';
import { pipingTakeoff } from './commands/pipingTakeoff';
import { updatePipeline } from './commands/updatePipeline';
import { updateLinesToSpec } from './commands/updateLinesToSpec';
import { setBendingMachines } from './commands/setBendingMachines';
import { setRunSpec } from './commands/setRunSpec';
import { adoptSpecPinning } from './commands/adoptSpecPinning';
import { pipingDerivationGuard, pipingDocument } from './derive';
import { pipingClashBodies } from './clashBodies';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { registerTakeoffSource } from '../../building/quantities/takeoffSources';
import { addPipingConstructionTakeoff } from './takeoffSource';
import { tapClashBodies } from './tapBodies';
import { registerAspectSource } from '../../systems/interference/aspectSources';
import { pipingAspectBodies } from './maintenanceEnvelopes';

export const pipingPlugin: CadPlugin = {
  name: 'piping',
  toolset: 'piping',
  commands: commandCatalog(
    addTieInPoint,
    addPipeTap,
    sizeReinforcingPad,
    updatePipeTap,
    deletePipeTap,
    createPipeline,
    setPipingSettings,
    updatePipeline,
    updateLinesToSpec,
    setBendingMachines,
    setRunSpec,
    adoptSpecPinning,
    setPipeLineNumber,
    routePipe,
    editRoute,
    insertInlineComponent,
    moveInlineComponent,
    removeInlineComponent,
    addBranch,
    convertPipeRun,
    pipingTakeoff,
    pipingConnectivity,
    checkPiping,
    setHeatTracing,
    lineHeatLoss,
    exportPipeStep,
    routeProblem,
    autoRoutePipe,
    autoRouteLines,
    routeLinesOrder,
    deletePipeRun,
    setRunEndCap,
  ),
  // check_clashes sees the pipe runs and their insulation once the plugin is installed (registered at install, not at import; the clash code does not import the plugin).
  onInstall: () => {
    registerClashSource(pipingClashBodies);
    registerClashSource(tapClashBodies);
    registerAspectSource(pipingAspectBodies);
    registerTakeoffSource(addPipingConstructionTakeoff);
  },
  guards: [pipingDerivationGuard],
  document: pipingDocument,
};
