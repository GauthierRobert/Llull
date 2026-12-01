/** Import / export: mesh formats, DXF, code exchange, exact STEP / IGES exchange with validation properties. */

import { commandCatalog } from '../schema';
import { exportStl } from './exportStl';
import { exportObj } from './exportFormats';
import { export3mf } from './export3mf';
import { exportUrdf } from './exportUrdf';
import { meshToSolid } from './meshToSolid';
import { exportGltf } from './exportGltf';
import { exportUsd } from './exportUsd';
import { importUsd } from './importUsd';
import { exportCode } from './exportCode';
import { applyCodeTrace } from './codeTrace';
import { importMesh } from './importMesh';
import { importGltf } from './importGltf';
import { importDxf } from './importDxf';
import { importSvg } from './importSvg';
import { importStepExact } from './importStepExact';
import { tessellateStep } from './tessellateStep';
import { exportStepAp242 } from './exportStepAp242';
import { exportIges, importIges } from './igesExchange';
import { verifyExchangeFile } from './verifyExchangeFile';
import { geometricValidationProperties } from './gvp';
import { exportDxf } from './exportDxf';
import { exportBatch } from './exportBatch';
import { exportSvg } from './exportSvg';
import { exportBcf } from './bcf/exportBcf';
import { importBcf } from './bcf/importBcf';
import { exportBcfViewpoint, importBcfViewpoint } from './bcf/bcfViewpoint';

export const exchangeCommands = commandCatalog(
  exportStl,
  exportObj,
  exportGltf,
  exportUsd,
  export3mf,
  exportUrdf,
  meshToSolid,
  exportCode,
  applyCodeTrace,
  importMesh,
  importGltf,
  importUsd,
  importDxf,
  importSvg,
  exportDxf,
  exportSvg,
  exportBatch,
  importStepExact,
  tessellateStep,
  exportStepAp242,
  exportIges,
  importIges,
  verifyExchangeFile,
  geometricValidationProperties,
  exportBcf,
  importBcf,
  exportBcfViewpoint,
  importBcfViewpoint,
);
