/**
 * Electrical plugin (systems 02 ELC, gap 12 S3P-M3), toolset `electrical`, slice `doc.systems.electrical`: containment specs, spec-driven runs with bends,
 * tiers and barriers (derived read-only bodies), cables, the containment graph with Dijkstra cable routing, schedules, checks and takeoff.
 */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { registerTakeoffSource } from '../../building/quantities/takeoffSources';
import { addRacewayTakeoff } from './takeoffSource';
import { importCableList } from './cables/cableCommands';
import { markerSchedule, placeCableMarkers, removeCableMarkers } from './markers/markerCommands';
import { correlateElectrical, importElectricalReference } from './reference/referenceCommands';
import { importInstruments } from './reference/instrumentCommands';
import { updateFromElectricalReference } from './reference/updateFromReference';
import { routeCables } from './cables/routeCables';
import { checkElectrical } from './checks/checkElectrical';
import { electricalClashBodies } from './clashBodies';
import { electricalDocument, electricalDerivationGuard } from './document';
import { convertCableTray } from './route/convertCableTray';
import { deleteContainmentRun } from './route/deleteRun';
import { reserveCableway } from './route/reserveCableway';
import { routeContainment } from './route/routeContainment';
import { cableSchedule, electricalTakeoff } from './schedules/schedules';
import { approveContainmentSpec, importContainmentSpec } from './spec/specCommands';

export const electricalPlugin: CadPlugin = {
  name: 'electrical',
  toolset: 'electrical',
  commands: commandCatalog(
    importContainmentSpec,
    approveContainmentSpec,
    routeContainment,
    reserveCableway,
    convertCableTray,
    deleteContainmentRun,
    importCableList,
    routeCables,
    cableSchedule,
    checkElectrical,
    electricalTakeoff,
    placeCableMarkers,
    removeCableMarkers,
    markerSchedule,
    importElectricalReference,
    correlateElectrical,
    importInstruments,
    updateFromElectricalReference,
  ),
  guards: [electricalDerivationGuard],
  document: electricalDocument,
  onInstall: () => {
    registerClashSource(electricalClashBodies);
    registerTakeoffSource(addRacewayTakeoff);
  },
};
