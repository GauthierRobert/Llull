/** Commands of the scan plugin (plant 10 SCN), toolset `scan`. */

import { commandCatalog } from '@core/commands/schema';
import { clearScanCrop, setScanCrop } from './cropCommands';
import { describePointCloud, measureCloud, nearestCloudPoint, queryCloudPoints } from './queryCommands';
import { attachPointCloud, detachPointCloud, updatePointCloud } from './referenceCommands';
import { acceptRegistration, applyRegistration, markRegistrationSupplied } from './registrationCommands';
import { computeBundleRegistration } from './bundleRegistration';
import { computeRegistration } from './registrationQuery';
import { extractPipes, fitPrimitive } from './fitCommands';
import { fitSteelMember } from './steelFitCommand';
import { sliceCloud } from './sliceCommand';
import { tracePipeCentreline } from './traceCommand';
import { acceptAsbuiltExtraction, commitAsbuiltExtraction } from './extractionCommands';
import { checkAsbuiltClash, cloudToModelDeviation } from './compareCommands';
import { checkPointClouds } from './checkCommand';
import { scanAcceptancePayload } from './acceptancePayloadCommand';

export const scanCommands = commandCatalog(
  attachPointCloud,
  updatePointCloud,
  detachPointCloud,
  setScanCrop,
  clearScanCrop,
  describePointCloud,
  queryCloudPoints,
  nearestCloudPoint,
  measureCloud,
  computeRegistration,
  computeBundleRegistration,
  applyRegistration,
  markRegistrationSupplied,
  acceptRegistration,
  sliceCloud,
  fitPrimitive,
  extractPipes,
  tracePipeCentreline,
  fitSteelMember,
  commitAsbuiltExtraction,
  acceptAsbuiltExtraction,
  cloudToModelDeviation,
  checkAsbuiltClash,
  checkPointClouds,
  scanAcceptancePayload,
);
