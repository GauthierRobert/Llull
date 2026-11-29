/** Persistent, associative measurements and their report (EN7). */

import { commandCatalog } from '../schema';
import { addMeasurement } from './addMeasurement';
import { deleteMeasurement } from './deleteMeasurement';
import { listMeasurements } from './listMeasurements';
import { measurementReport } from './measurementReport';

export const measurementCommands = commandCatalog(addMeasurement, deleteMeasurement, listMeasurements, measurementReport);
