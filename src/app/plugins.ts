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
  hvacPlugin,
  supportsPlugin,
  spacesPlugin,
  coordinatesPlugin,
  scanPlugin,
  pipeStressPlugin,
  structuresPlugin,
  fireproofingPlugin,
  penetrationsPlugin,
  steelConnectionsPlugin,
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
  installPlugin(hvacPlugin);
  installPlugin(supportsPlugin);
  installPlugin(spacesPlugin);
  installPlugin(coordinatesPlugin);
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
