/**
 * Supports plugin (systems 03 SVC supports, gap 12 S3P-M5), toolset `supports`, slice `doc.systems.supports`: component catalogues with rated loads, assembly templates
 * with selection rules, supports placed on pipe runs (steel, assembly and rod / leg re-derived), loads, capacity check, BOM and drawings.
 */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { registerTakeoffSource } from '../../building/quantities/takeoffSources';
import { addSupportTakeoff } from './takeoffSource';
import { registerTodoProvider } from '../coordination/todoProviders';
import { wrapCheck } from '../coordination/todo/wrapCheck';
import { defineSupportAssembly, importSupportCatalog } from './catalogCommands';
import { supportClashBodies } from './clashBodies';
import { getSupports, supportCount } from './model';
import { supportsDerivationGuard, supportsDocument } from './document';
import { exportSupportDrawing } from './drawing';
import { placeDesignedSupport, removeDesignedSupport } from './designed/placeDesigned';
import { placeSupports } from './placeSupports';
import { placeTrapeze } from './placeTrapeze';
import { checkSupports, supportBom, supportLoads } from './queries';

export const supportsPlugin: CadPlugin = {
  name: 'supports',
  toolset: 'supports',
  commands: commandCatalog(
    importSupportCatalog,
    defineSupportAssembly,
    placeSupports,
    placeTrapeze,
    placeDesignedSupport,
    removeDesignedSupport,
    supportLoads,
    checkSupports,
    supportBom,
    exportSupportDrawing,
  ),
  guards: [supportsDerivationGuard],
  document: supportsDocument,
  onInstall: () => {
    registerClashSource(supportClashBodies);
    registerTakeoffSource(addSupportTakeoff);
    registerTodoProvider(
      wrapCheck({
        name: 'check_supports',
        discipline: 'supports',
        command: 'check_supports',
        params: {},
        key: 'findings',
        when: (doc) => doc.systems?.supports !== undefined && supportCount(getSupports(doc)) > 0,
      }),
    );
  },
};
