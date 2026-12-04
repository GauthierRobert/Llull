// Composition root of the default domain plugins (app, backend, CLI, test setup): the only place that knows the domains.

import { installPlugin } from '@core/plugins/host';
import {
  buildingPlugin,
  civilPlugin,
  industrialPlugin,
  pipingCatalogPlugin,
  pipingFabricationPlugin,
  pidPlugin,
  pipingPlugin,
  plantDataPlugin,
  plantDisplayPlugin,
  plantEquipmentPlugin,
  s3dInteropPlugin,
  coordinationPlugin,
  constructionPlugin,
  interferencePlugin,
  electricalPlugin,
  servicePortsPlugin,
  equipmentFoundationsPlugin,
  materialHandlingPlugin,
  equipmentPlacementPlugin,
  hvacPlugin,
  supportsPlugin,
  spacesPlugin,
  coordinatesPlugin,
  drawingsPlugin,
  scanPlugin,
  pipeStressPlugin,
  structuresPlugin,
  fireproofingPlugin,
  penetrationsPlugin,
  steelConnectionsPlugin,
  namingPlugin,
  relationshipsPlugin,
  copyPlugin,
  copyLinksLatePlugin,
} from '@aec/index';
import {
  caePlugin,
  corrosionPlugin,
  environmentPlugin,
  electroOpticalPlugin,
  explicitPlugin,
  selectionPlugin,
  topologyPlugin,
  vibroacousticsPlugin,
} from '@cae/index';
import {
  aerodynamicsPlugin,
  cfdPlugin,
  compositesPlugin,
  fastenersPlugin,
  fluidsPlugin,
  sheetMetalPlugin,
  surfacingPlugin,
} from '@aero/index';
import { dynamicsPlugin } from '@dynamics/index';
import { implicitPlugin } from '@implicit/index';
import { designPlugin } from '@design/index';
import { plmPlugin } from '@plm/index';

/** Install every default domain plugin (idempotent). */
export function installDefaultPlugins(): void {
  installPlugin(dynamicsPlugin);
  installPlugin(buildingPlugin);
  installPlugin(industrialPlugin);
  installPlugin(civilPlugin);
  // copy first: a linked replica is synchronised before piping / ports / placement reconcile, so the runs on its nozzles follow or break like the source's
  installPlugin(copyPlugin);
  // placement before piping: the runs attached to moved equipment re-route after it has followed its reference
  installPlugin(equipmentPlacementPlugin);
  installPlugin(pipingPlugin);
  installPlugin(pipingFabricationPlugin);
  installPlugin(pipingCatalogPlugin);
  installPlugin(structuresPlugin);
  installPlugin(steelConnectionsPlugin);
  installPlugin(fireproofingPlugin);
  installPlugin(penetrationsPlugin);
  installPlugin(pipeStressPlugin);
  installPlugin(plantEquipmentPlugin);
  installPlugin(plantDataPlugin);
  installPlugin(pidPlugin);
  installPlugin(s3dInteropPlugin);
  installPlugin(coordinationPlugin);
  installPlugin(constructionPlugin);
  installPlugin(interferencePlugin);
  installPlugin(electricalPlugin);
  installPlugin(servicePortsPlugin);
  installPlugin(equipmentFoundationsPlugin);
  installPlugin(materialHandlingPlugin);
  installPlugin(hvacPlugin);
  installPlugin(supportsPlugin);
  // run and support links settle after piping and supports (their sources are stretched by then)
  installPlugin(copyLinksLatePlugin);
  installPlugin(spacesPlugin);
  installPlugin(namingPlugin);
  installPlugin(relationshipsPlugin);
  installPlugin(coordinatesPlugin);
  installPlugin(drawingsPlugin);
  installPlugin(plantDisplayPlugin);
  installPlugin(caePlugin);
  installPlugin(topologyPlugin);
  installPlugin(sheetMetalPlugin);
  installPlugin(fastenersPlugin);
  installPlugin(aerodynamicsPlugin);
  installPlugin(surfacingPlugin);
  installPlugin(compositesPlugin);
  installPlugin(fluidsPlugin);
  installPlugin(cfdPlugin);
  installPlugin(designPlugin);
  installPlugin(plmPlugin);
  installPlugin(explicitPlugin);
  installPlugin(scanPlugin);
  installPlugin(implicitPlugin);
  installPlugin(vibroacousticsPlugin);
  installPlugin(corrosionPlugin);
  installPlugin(electroOpticalPlugin);
  installPlugin(selectionPlugin);
  installPlugin(environmentPlugin);
}
