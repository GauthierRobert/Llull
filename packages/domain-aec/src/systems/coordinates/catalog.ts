import { commandCatalog } from '@core/commands/schema';
import { addElevationPlane, addRadialGrid } from './commands/addGridCommands';
import { coordinatesInFrame } from './commands/coordinatesInFrame';
import { defineCoordinateSystem } from './commands/defineCoordinateSystem';
import { gridPoint } from './commands/gridPoint';
import { listCoordinateSystems } from './commands/listCoordinateSystems';

/** Commands of the `coordinates` plugin (toolset `coordinates`). */
export const coordinatesCatalog = commandCatalog(
  defineCoordinateSystem,
  coordinatesInFrame,
  addElevationPlane,
  addRadialGrid,
  gridPoint,
  listCoordinateSystems,
);
