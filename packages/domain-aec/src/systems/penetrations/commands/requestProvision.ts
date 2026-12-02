/** `request_provision` (FR-SVC-15): ask for an opening or a sleeve at crossings of a service with a host, sized from OD + 2 x insulation + 2 x clearance and linked to the crossing. */

import type { CadDocument } from '@core/model/types';
import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { nextId } from '@lib/id';
import { getBuilding } from '../../../building/model';
import { getPiping } from '../../../plant/piping/model';
import { getElectrical } from '../../electrical/model';
import { getHvac } from '../../hvac/model';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { findCrossings, type Crossing } from '../crossings';
import { PROVISION_TYPES, getPenetrations, withPenetrations, type Provision } from '../model';
import { provisionSnapshot } from '../sizing';
import { provisionRow } from './rows';

const knownSource = (doc: CadDocument, id: string): boolean =>
  own(getPiping(doc).runs, id) !== undefined ||
  own(getHvac(doc).runs, id) !== undefined ||
  own(getElectrical(doc).runs, id) !== undefined ||
  own(getBuilding(doc).elements, id) !== undefined;

/**
 * @affects systems.penetrations.provisions (one new provision per unopened crossing selected; a crossing whose provision was rejected gets that provision re-requested in place, same id)
 * @invariant size = service OD + 2 x insulation + 2 x clearanceMm (round: inner diameter; rect: width x height); the provision is linked to its crossing (service + host + nearest crossing) and follows the service when it moves (reconcile); ids are step-scoped (`provision-<step>.<k>`); crossings that are already opened or provided are skipped
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown service / host id -> PEN_SOURCE_UNKNOWN / PEN_HOST_UNKNOWN; nothing left to provide -> PEN_NO_CROSSING (nothing applied)
 */
export const requestProvision = defineCommand({
  name: 'request_provision',
  description:
    'Request a provision for a void: an "opening" (hole in the host) or a "sleeve" (pipe sleeve through it) at every UNOPENED crossing (find_penetrations) selected by `crossing` (the service: runId = pipe run or legacy pipe, ductId = duct run, trayId = tray / conduit run; optional ordinal = the n-th crossing of that service with the host) and / or `host` (host element id: slab, wall, grating, steel member); with neither, every unopened crossing. ' +
    'Size = service outside size + 2 x insulation + 2 x clearanceMm (clearance is PER SIDE, default 25 mm): a round service gets an inner diameter (data.penetrations[].innerDiameterMm), a rectangular one innerWidthMm x innerHeightMm. ' +
    'The provision is linked to its crossing: it moves and resizes with the service (re-derived after every change), and is reported as an orphan (SVC_PROVISION_ORPHAN) when the service no longer crosses the host. Status starts "requested" (set_provision_status approves / rejects it; create_openings_from_provisions cuts approved ones). ' +
    'requiredRatingMin = fire resistance the host demands of the penetration seal (then assign_firestop must give a seal at least that rated). A crossing that is opened or already has a provision is skipped. Mm documents only.',
  params: z.object({
    crossing: z
      .object({
        runId: z.string().describe('Pipe run id (or legacy pipe element id).').optional(),
        ductId: z.string().describe('Duct run id.').optional(),
        trayId: z.string().describe('Tray / conduit containment run id (or legacy tray element id).').optional(),
        ordinal: z.number().int().min(0).describe('Only the n-th (0-based) crossing of that service with each host.').optional(),
      })
      .describe('Select the crossings of one service (give exactly one of runId, ductId, trayId).')
      .optional(),
    host: z.string().describe('Only crossings with this host element id.').optional(),
    type: z.enum(PROVISION_TYPES).describe('"opening" (default) or "sleeve".').optional(),
    clearanceMm: z
      .number()
      .finite()
      .min(0)
      .max(500)
      .describe('Annulus per side between the service (with insulation) and the void, mm. Default 25.')
      .optional(),
    requiredRatingMin: z
      .number()
      .finite()
      .positive()
      .max(1000)
      .describe('Fire resistance the host demands of the seal, minutes.')
      .optional(),
    note: z.string().max(500).describe('Remark stored on the provisions.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'request_provision', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const ids = [params.crossing?.runId, params.crossing?.ductId, params.crossing?.trayId].filter((id): id is string => id !== undefined);
    if (ids.length > 1) return fail('PEN_SOURCE_UNKNOWN', 'give exactly one of crossing.runId, ductId, trayId', ids, ['crossing']);
    const sourceId = ids[0];
    if (sourceId !== undefined && !knownSource(doc, sourceId))
      return fail('PEN_SOURCE_UNKNOWN', `no service run ${sourceId}`, [sourceId], ['crossing']);
    if (params.host !== undefined && own(getBuilding(doc).elements, params.host) === undefined)
      return fail('PEN_HOST_UNKNOWN', `no host element ${params.host}`, [params.host], ['host']);
    const found = findCrossings(doc, ctx?.spatialIndex);
    const wanted = found.crossings.filter(
      (crossing: Crossing) =>
        crossing.status === 'unopened' &&
        (sourceId === undefined || crossing.sourceId === sourceId) &&
        (params.host === undefined || crossing.hostId === params.host) &&
        (params.crossing?.ordinal === undefined || crossing.ordinal === params.crossing.ordinal),
    );
    if (wanted.length === 0)
      return fail('PEN_NO_CROSSING', 'no unopened crossing matches', [...ids, ...(params.host === undefined ? [] : [params.host])]);
    const slice = getPenetrations(doc);
    const clearanceMm = params.clearanceMm ?? 25;
    const type = params.type ?? 'opening';
    const made: Provision[] = wanted.map((crossing) => {
      const previous = crossing.provisionId === undefined ? undefined : own(slice.provisions, crossing.provisionId);
      return {
        id: previous?.id ?? nextId('provision'),
        type,
        status: 'requested',
        sourceId: crossing.sourceId,
        hostId: crossing.hostId,
        serviceKind: crossing.sourceKind,
        clearanceMm,
        ...provisionSnapshot(crossing, clearanceMm),
        ...(params.requiredRatingMin === undefined ? {} : { requiredRatingMin: params.requiredRatingMin }),
        ...(params.note === undefined ? {} : { note: params.note }),
      };
    });
    const replaced = new Set(slice.order.filter((id) => made.some((provision) => provision.id === id)));
    const document = withPenetrations(doc, {
      ...slice,
      provisions: { ...slice.provisions, ...Object.fromEntries(made.map((provision) => [provision.id, provision])) },
      order: [...slice.order, ...made.filter((provision) => !replaced.has(provision.id)).map((provision) => provision.id)],
    });
    return {
      document,
      summary: `Requested ${made.length} ${type} provision(s): ${made.map((provision) => `${provision.id} for ${provision.sourceId} x ${provision.hostId} ${provision.shape === 'round' ? `ø ${provision.sizeMm[0]}` : `${provision.sizeMm[0]} x ${provision.sizeMm[1]}`} mm`).join('; ')} (clearance ${clearanceMm} mm per side).`,
      affected: made.map((provision) => provision.id),
      data: { penetrations: made.map(provisionRow) },
    };
  },
});
