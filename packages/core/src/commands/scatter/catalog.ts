/** Scattering Components over surfaces (RV1 RV-M8). */

import { commandCatalog } from '../schema';
import { scatterOnSurface } from './scatterOnSurface';

export const scatterCommands = commandCatalog(scatterOnSurface);
