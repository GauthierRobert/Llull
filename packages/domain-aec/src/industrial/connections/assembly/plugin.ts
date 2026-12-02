/**
 * Steel connections plugin (gap 12 S3P-M9, FR-S3P-48), toolset `building`, slice `doc.plant.steelConnections`: frame connections with end offsets (re-evaluated when the support moves)
 * and autoconnect by tolerance, assembly connections by rule (shear clip, fin plate, gusset, splice, cope) with derived plate bodies (display mesh, clash source, IfcPlate), member split
 * at nodes. Extends the industrial steel home (members, base plates, moment connections).
 */

import type { CadDocument, Entity } from '@core/model/types';
import type { DerivationGuard } from '@core/commands/derivation';
import type { CadPlugin, DocumentExtension } from '@core/plugins/plugin';
import { isRecord } from '@lib/isRecord';
import { registerClashSource } from '../../clash/clashSources';
import { steelConnectionsCatalog } from './catalog';
import { connectionClashBodies } from './clashBodies';
import { connectionEntityIds, withConnectionEntities } from './entities';
import { reconcileSteelConnections } from './reconcile';
import { steelConnectionsErrors } from './validate';

const rawSlice = (raw: Record<string, unknown>): unknown => (isRecord(raw['plant']) ? raw['plant']['steelConnections'] : undefined);

const steelConnectionsDocument: DocumentExtension = {
  validate: (raw) => steelConnectionsErrors(rawSlice(raw)),
  derivedEntityIds: (doc) => connectionEntityIds(doc),
  reconcile: reconcileSteelConnections,
  restore: (raw) => {
    const saved = rawSlice(raw);
    if (saved === undefined || steelConnectionsErrors(saved).length > 0 || !isRecord(raw['entities']) || !Array.isArray(raw['order']))
      return raw;
    try {
      return withConnectionEntities(raw as unknown as CadDocument) as unknown as Record<string, unknown>;
    } catch {
      return raw;
    }
  },
};

const sameEntity = (a: Entity | undefined, b: Entity | undefined): boolean =>
  a === b || (a !== undefined && b !== undefined && JSON.stringify(a) === JSON.stringify(b));

/** Connection bodies change only through re-derivation; a direct edit is refused. */
const steelConnectionsGuard: DerivationGuard = {
  domain: 'steelConnections',
  check(previous: CadDocument, next: CadDocument) {
    if (next.entities === previous.entities) return null;
    const edited = [...connectionEntityIds(previous)].filter((id) => !sameEntity(previous.entities[id], next.entities[id]));
    if (edited.length === 0 || withConnectionEntities(next) === next) return null;
    return `it would edit the derived geometry of steel connection body(ies) ${edited.slice(0, 5).join(', ')}. Connections change through add_assembly_connections and follow their members; derived geometry is read-only.`;
  },
};

export const steelConnectionsPlugin: CadPlugin = {
  name: 'steelConnections',
  toolset: 'building',
  commands: steelConnectionsCatalog,
  document: steelConnectionsDocument,
  guards: [steelConnectionsGuard],
  onInstall: () => registerClashSource(connectionClashBodies),
};
