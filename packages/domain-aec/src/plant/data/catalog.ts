import { commandCatalog } from '@core/commands/schema';
import { assignPlantObject } from './commands/assignPlantObject';
import { assignPlantObjects } from './commands/assignPlantObjects';
import { checkIfcRequirements } from './commands/checkIfcRequirements';
import { checkPlantData } from './commands/checkPlantData';
import { applyObjectFilter } from './filters/commands/applyObjectFilter';
import { defineObjectFilter } from './filters/commands/defineObjectFilter';
import { defineSelectSet } from './filters/commands/defineSelectSet';
import { deleteObjectFilter, deleteSelectSet } from './filters/commands/deleteFilterRecords';
import { exportHandover } from './commands/exportHandover';
import { exportPlantData } from './commands/exportPlantData';
import { definePlantClass } from './commands/defineClass';
import { definePlantHierarchy } from './commands/defineHierarchy';
import { ifcSummary } from './commands/ifcSummary';
import { importPlantData } from './commands/importPlantData';
import { importSelectList } from './commands/importSelectList';
import { importTagList } from './commands/importTagList';
import { loadPlantClassLibrary } from './commands/loadPlantClassLibrary';
import { plantDataTable } from './commands/plantDataTable';
import { plantReport } from './commands/plantReport';
import { renumberTags } from './commands/renumberTags';
import { saveReportDefinition } from './commands/saveReportDefinition';
import { setDeliverableStatus } from './commands/setDeliverableStatus';
import { setPlantProperties } from './commands/setPlantProperties';
import { setTagFormat } from './commands/setTagFormat';
import { unassignPlantObject } from './commands/unassignPlantObject';

export const plantDataCatalog = commandCatalog(
  definePlantHierarchy,
  definePlantClass,
  loadPlantClassLibrary,
  setTagFormat,
  assignPlantObject,
  assignPlantObjects,
  setPlantProperties,
  unassignPlantObject,
  plantDataTable,
  checkPlantData,
  plantReport,
  exportPlantData,
  importPlantData,
  importTagList,
  importSelectList,
  renumberTags,
  saveReportDefinition,
  ifcSummary,
  checkIfcRequirements,
  setDeliverableStatus,
  exportHandover,
  defineObjectFilter,
  applyObjectFilter,
  defineSelectSet,
  deleteObjectFilter,
  deleteSelectSet,
);
