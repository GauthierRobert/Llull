/** 14 FLL flight-loads commands. */

import { commandCatalog } from '@core/commands/schema';
import { checkRotorResonance } from './checkRotorResonance';
import { createDropCase } from './createDropCase';
import { exportFlightLoads } from './exportFlightLoads';
import { setFreeBodySupport } from './freeBodySupport';
import { setModalSpinSweep } from './setModalSpinSweep';
import { printCommands } from './print/catalog';

export const flightLoadCommands = [
  ...commandCatalog(checkRotorResonance, createDropCase, exportFlightLoads, setFreeBodySupport, setModalSpinSweep),
  ...printCommands,
];
