/**
 * HVAC plugin (systems 01 HVC, gap 12 S3P-M4), toolset `hvac`, slice `doc.systems.hvac`: specs, air systems, duct runs with spec elbows / tees / transitions
 * (derived read-only bodies), inline components and terminals, sizing, path pressure drops, checks, takeoff, clash bodies, IFC and a To Do provider.
 */

import { commandCatalog } from '@core/commands/schema';
import type { CadPlugin } from '@core/plugins/plugin';
import { registerClashSource } from '../../industrial/clash/clashSources';
import { registerTodoProvider } from '../coordination/todoProviders';
import { wrapCheck } from '../coordination/todo/wrapCheck';
import { checkHvac } from './checks/checkHvac';
import { hvacClashBodies } from './clashBodies';
import { addAirTerminal, insertDuctComponent } from './commands/components';
import { hvacPressureDrop, sizeDucts } from './commands/sizeDucts';
import { hvacTakeoff } from './commands/takeoff';
import { hvacDerivationGuard, hvacDocument } from './document';
import { routeDuct } from './route/routeDuct';
import { approveHvacSpec, createHvacSpec, importHvacSpec } from './spec/specCommands';
import { createHvacSystem } from './systemCommands';

export const hvacPlugin: CadPlugin = {
  name: 'hvac',
  toolset: 'hvac',
  commands: commandCatalog(
    importHvacSpec,
    createHvacSpec,
    approveHvacSpec,
    createHvacSystem,
    routeDuct,
    insertDuctComponent,
    addAirTerminal,
    sizeDucts,
    hvacPressureDrop,
    checkHvac,
    hvacTakeoff,
  ),
  guards: [hvacDerivationGuard],
  document: hvacDocument,
  onInstall: () => {
    registerClashSource(hvacClashBodies);
    registerTodoProvider(
      wrapCheck({
        name: 'check_hvac',
        discipline: 'hvac',
        command: 'check_hvac',
        params: {},
        key: 'findings',
        when: (doc) => doc.systems?.hvac !== undefined,
      }),
    );
  },
};
