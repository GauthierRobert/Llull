import { commandCatalog } from '@core/commands/schema';
import { addKeyPlan } from './commands/addKeyPlan';
import { createDrawingsByQuery } from './commands/createDrawingsByQuery';
import { createVolumeDrawings } from './commands/createVolumeDrawings';
import { deleteDrawings } from './commands/deleteDrawings';
import { defineLabelRule } from './commands/defineLabelRule';
import { defineViewStyle } from './commands/defineViewStyle';
import { exportVolumeDrawing } from './commands/exportVolumeDrawing';
import { listViewStyles } from './commands/listViewStyles';
import { refreshDrawings } from './commands/refreshDrawings';
import { setDrawingTemplate } from './commands/setDrawingTemplate';
import { updateDrawings } from './commands/updateDrawings';

/** Commands of the `drawings` plugin (toolset `drawings`). */
export const drawingsCatalog = commandCatalog(
  defineViewStyle,
  defineLabelRule,
  listViewStyles,
  createVolumeDrawings,
  createDrawingsByQuery,
  refreshDrawings,
  updateDrawings,
  addKeyPlan,
  setDrawingTemplate,
  exportVolumeDrawing,
  deleteDrawings,
);
