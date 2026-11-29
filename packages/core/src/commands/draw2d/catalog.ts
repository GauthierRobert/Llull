/** 2D drafting: lines, arcs, curves, belts, text, dimensions and image underlays. */

import { commandCatalog } from '../schema';
import { drawPolyline, drawArc, drawRectangle, drawPoint } from './basic';
import { drawEllipse, drawSpline, drawInvolute } from './curves';
import { hatchRegion } from './hatchRegion';
import { editHatch } from './editHatch';
import { hatchAtPoint } from './hatchAtPoint';
import { addText, addDimension } from './annotate';
import {
  applyDimensionStyle,
  createDimensionStyle,
  deleteDimensionStyle,
  listDimensionStyles,
  setActiveDimensionStyle,
  updateDimensionStyle,
} from './dimensionStyles';
import { associateDimension, checkDimensions, dissociateDimension } from './dimensionAssociation';
import { drawBeltAround } from './belt';
import { addImageUnderlay, calibrateUnderlayCommand, setUnderlay, imageToWorld } from './underlay';
import { createSketchPlane, placeOnSketchPlane } from './sketchPlanes';
import { breakSketchLink, projectEdgesToSketch } from './sketchLinks';

export const draw2dCommands = commandCatalog(
  drawPolyline,
  drawArc,
  drawRectangle,
  drawPoint,
  drawEllipse,
  drawSpline,
  hatchRegion,
  editHatch,
  hatchAtPoint,
  addText,
  addDimension,
  createDimensionStyle,
  updateDimensionStyle,
  deleteDimensionStyle,
  applyDimensionStyle,
  setActiveDimensionStyle,
  listDimensionStyles,
  associateDimension,
  dissociateDimension,
  checkDimensions,
  drawInvolute,
  drawBeltAround,
  addImageUnderlay,
  calibrateUnderlayCommand,
  setUnderlay,
  imageToWorld,
  createSketchPlane,
  placeOnSketchPlane,
  projectEdgesToSketch,
  breakSketchLink,
);
