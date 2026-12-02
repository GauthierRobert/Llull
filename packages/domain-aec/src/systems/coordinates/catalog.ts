import { commandCatalog } from '@core/commands/schema';
import { addElevationPlane, addRadialGrid } from './commands/addGridCommands';
import { coordinatesInFrame } from './commands/coordinatesInFrame';
import { defineAlignmentFrame } from './commands/defineAlignmentFrame';
import { defineCoordinateSystem } from './commands/defineCoordinateSystem';
import { defineMapConversion } from './commands/defineMapConversion';
import { defineShipFrames } from './commands/defineShipFrames';
import { exportGrid } from './commands/exportGrid';
import { importGrid } from './commands/importGrid';
import { gridPoint } from './commands/gridPoint';
import { listCoordinateSystems } from './commands/listCoordinateSystems';
import { setActiveCoordinateSystem } from './commands/setActiveCoordinateSystem';

/** Commands of the `coordinates` plugin (toolset `coordinates`). */
export const coordinatesCatalog = commandCatalog(
  defineCoordinateSystem,
  defineShipFrames,
  defineAlignmentFrame,
  defineMapConversion,
  setActiveCoordinateSystem,
  coordinatesInFrame,
  addElevationPlane,
  addRadialGrid,
  gridPoint,
  exportGrid,
  importGrid,
  listCoordinateSystems,
);
