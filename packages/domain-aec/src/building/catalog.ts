/**
 * Building (AEC / BIM) commands — levels, walls, openings, slabs, sheets, IFC, takeoff — the `building` plugin's catalog (see plugin.ts).
 */

import { commandCatalog } from '@core/commands/schema';
import { addLevel, updateLevel, deleteLevel, setActiveLevel, setProjectInfo, describeBuilding } from './elements/levels';
import { addGridLine, addGridSystem } from './elements/grid';
import { drawWalls, updateWall } from './elements/walls';
import { addDoor, addWindow, updateOpening } from './elements/openings';
import { addSlab, addColumn, addBeam, addStair } from './elements/structure';
import { addRoom, deleteBuildingElement, moveBuildingElement, copyLevelElements } from './elements/elements';
import { exportBuildingDxf } from './exchange/dxfExport';
import { exportPlanSheet } from './drawings/sheet';
import { exportElevationSheet } from './drawings/elevation';
import { exportIfc } from './exchange/exportIfcCommand';
import { addBuildingTemplate } from './templates';
import { addSlabOpening, deleteSlabOpening } from './elements/slabOpenings';
import { setSlabLayers } from './elements/slabLayers';
import { addSlabByBoundary } from './elements/slabBoundary';
import { addCurvedWall } from './elements/curvedWalls';
import { setWallLayers } from './elements/wallLayers';
import { splitWall } from './elements/wallSplit';
import { setElementAppearance } from './elements/elementAppearance';
import { quantityTakeoff, buildingSchedule, setCostRates, estimateCost } from './quantities/takeoff';

// prettier-ignore
export const buildingCommands = commandCatalog(
  addLevel, updateLevel, deleteLevel, setActiveLevel, setProjectInfo, describeBuilding, addGridLine, addGridSystem, drawWalls, updateWall,
  addDoor, addWindow, updateOpening, addSlab, setSlabLayers, addSlabByBoundary, addColumn, addBeam, addStair, addSlabOpening, deleteSlabOpening, addRoom,
  deleteBuildingElement, moveBuildingElement, copyLevelElements, quantityTakeoff, buildingSchedule, setCostRates, estimateCost, exportBuildingDxf,
  exportPlanSheet, exportElevationSheet, exportIfc, addBuildingTemplate, addCurvedWall, setWallLayers, splitWall, setElementAppearance,
);
