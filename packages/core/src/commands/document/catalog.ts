/** Document settings: units, layers, materials (and their property and material models), camera, clear. */

import { commandCatalog } from '../schema';
import { setUnits } from './units';
import { addLayer, updateLayer, setEntityLayer, deleteLayer } from './layers';
import { setEntityStyle } from './entityStyle';
import { createLayerFilter, deleteLayerFilter } from './layerFilters';
import { createMaterial, assignMaterial } from './materials';
import { clearDocument } from './clearDocument';
import { upgradeDocument } from './upgradeDocument';
import { setCamera, fitView } from './camera';
import { definePropertyModel, removePropertyModel } from './propertyModels';
import { evaluateProperty, sampleProperty } from './propertyQueries';
import { fitPropertyModel } from './fitPropertyModel';
import { checkPropertyModels } from './checkPropertyModels';
import { addMaterialModel, removeMaterialModel } from './materialModels';
import { defineConstitutiveSet } from './constitutiveSets';
import { checkMaterialModels } from './checkMaterialModels';
import { kernelInfo } from './kernelInfo';
import { setModelingTolerance } from './modelingTolerance';
import { setMeshStorage } from './meshStorage';
import { setSiteContext, clearSiteContext, sunPosition } from './siteContext';
import { setSiteCrs, clearSiteCrs, listCrs } from './siteCrs';
import { convertCoordinates } from './convertCoordinates';
import { setSelection } from './setSelection';

export const documentCommands = commandCatalog(
  setUnits,
  addLayer,
  updateLayer,
  setEntityLayer,
  deleteLayer,
  setEntityStyle,
  createLayerFilter,
  deleteLayerFilter,
  createMaterial,
  assignMaterial,
  clearDocument,
  upgradeDocument,
  setCamera,
  fitView,
  definePropertyModel,
  removePropertyModel,
  evaluateProperty,
  sampleProperty,
  fitPropertyModel,
  checkPropertyModels,
  addMaterialModel,
  removeMaterialModel,
  defineConstitutiveSet,
  checkMaterialModels,
  kernelInfo,
  setModelingTolerance,
  setMeshStorage,
  setSelection,
  setSiteContext,
  clearSiteContext,
  sunPosition,
  setSiteCrs,
  clearSiteCrs,
  listCrs,
  convertCoordinates,
);
