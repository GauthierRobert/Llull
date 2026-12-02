/**
 * Penetrations plugin (systems 03 SVC-M4, gap 12 S3P-M9, FR-SVC-14..16 / FR-S3P-18), toolset `coordination`, slice `doc.systems.penetrations`: crossings of pipe runs, ducts and trays /
 * conduits with slabs, walls, gratings and members (re-derived on every read), provisions (opening / sleeve) linked to their crossing, firestops, the To Do List provider, the clash
 * exemption of covered crossings and the IFC openings / sleeves.
 */

import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { registerClashExemptions } from '../../industrial/clash/clashSources';
import { registerTodoProvider } from '../coordination/todoProviders';
import { penetrationsCatalog } from './catalog';
import { coveredCrossingPairs } from './clashExemptions';
import { reconcileProvisions } from './reconcile';
import { penetrationsTodoProvider } from './todoProvider';
import { penetrationsErrors } from './validate';

const penetrationsDocument: DocumentExtension = {
  validate: (raw) => {
    const systems = raw['systems'];
    return isRecord(systems) ? penetrationsErrors(systems['penetrations']) : [];
  },
  derivedEntityIds: () => new Set(),
  restore: (raw) => raw,
  reconcile: reconcileProvisions,
};

export const penetrationsPlugin: CadPlugin = {
  name: 'penetrations',
  toolset: 'coordination',
  commands: penetrationsCatalog,
  document: penetrationsDocument,
  onInstall: () => {
    registerTodoProvider(penetrationsTodoProvider);
    registerClashExemptions((doc) => (doc.systems?.penetrations === undefined ? new Set() : coveredCrossingPairs(doc)));
  },
};
