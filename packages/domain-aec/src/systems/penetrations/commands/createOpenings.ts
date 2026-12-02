/** `create_openings_from_provisions` (FR-SVC-15): cut the approved provisions into their hosts. */

import { defineCommand, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { execute } from '@core/commands/registry';
import type { CadDocument } from '@core/model/types';
import { own } from '../../shared/own';
import { refusePenetrations } from '../codes';
import { findCrossings, matchProvisions } from '../crossings';
import { planFootprint } from '../geometry';
import { getPenetrations, provisionsOf, withPenetrations, type Provision } from '../model';
import { provisionRow } from './rows';

/**
 * @affects building slabs[].openings (a real opening per provision on a slab, composed through add_slab_opening), systems.penetrations.provisions[].realized
 * @invariant only approved provisions (or requested ones with includeRequested) that are not yet realized and still have a crossing are cut; the opening is the plan hull of the void (inner size) at the slab faces, a round void a 24-gon circumscribing the circle; walls, gratings and members get a realization RECORD (the crossing counts as opened by the provision, no wall / member geometry is cut); partial results are applied, refused ones are listed
 * @failure non-mm -> PEN_UNITS_UNSUPPORTED; unknown id -> PEN_PROVISION_UNKNOWN; nothing approved to cut -> PEN_NOT_APPROVED; every cut refused by the host -> PEN_OPENING_REFUSED
 */
export const createOpeningsFromProvisions = defineCommand({
  name: 'create_openings_from_provisions',
  description:
    'Cut the approved provisions (set_provision_status approved) into their hosts. On a SLAB each provision becomes a real opening (add_slab_opening, composed): the plan outline of the void (inner diameter / width x height, a round void as a 24-sided polygon around the circle) at the slab faces, so the crossing is then "opened" and drops out of check_penetrations / check_clashes. ' +
    'On a wall, grating or steel member the provision is marked realized as a RECORD that the crossing check honours (the host mesh is not cut). Provisions already realized, or whose service no longer crosses the host (orphans), are skipped; an opening the slab refuses (outside the slab, touching an edge or another opening) is listed and the others still apply. ' +
    'provisionIds default = every approved provision; includeRequested also cuts requested ones. Mm documents only.',
  params: z.object({
    provisionIds: z.array(z.string()).max(10000).describe('Provision ids to cut. Default: every approved provision.').optional(),
    includeRequested: z.boolean().describe('Also cut provisions still in status "requested". Default false.').optional(),
  }),
  run: (doc, params, ctx): CommandResult => {
    const fail = (code: string, message: string, ids: readonly string[] = [], paths: readonly string[] = []): CommandResult =>
      refusePenetrations(doc, 'create_openings_from_provisions', code, message, ids, paths);
    if (doc.units !== 'mm') return fail('PEN_UNITS_UNSUPPORTED', `the document unit is ${doc.units}`);
    const slice = getPenetrations(doc);
    const unknown = (params.provisionIds ?? []).filter((id) => own(slice.provisions, id) === undefined);
    if (unknown.length > 0) return fail('PEN_PROVISION_UNKNOWN', `no provision ${unknown.join(', ')}`, unknown, ['provisionIds']);
    const cuttable = (provision: Provision): boolean =>
      provision.realized === undefined &&
      (provision.status === 'approved' || (params.includeRequested === true && provision.status === 'requested'));
    const chosen = provisionsOf(slice).filter(
      (provision) => (params.provisionIds === undefined || params.provisionIds.includes(provision.id)) && cuttable(provision),
    );
    if (chosen.length === 0) return fail('PEN_NOT_APPROVED', 'no approved, unrealized provision to cut', params.provisionIds ?? []);
    const found = findCrossings(doc, ctx?.spatialIndex);
    const matched = matchProvisions(found.crossings, chosen);
    const crossingOf = new Map(
      [...matched].map(([key, provision]) => [provision.id, found.crossings.find((crossing) => crossing.key === key)]),
    );
    let current: CadDocument = doc;
    const realized = new Map<string, NonNullable<Provision['realized']>>();
    const refused: string[] = [];
    for (const provision of chosen) {
      const crossing = crossingOf.get(provision.id);
      if (crossing === undefined) {
        refused.push(`${provision.id}: no crossing (orphan)`);
        continue;
      }
      if (crossing.hostKind !== 'slab') {
        realized.set(provision.id, { kind: 'record', hostId: provision.hostId });
        continue;
      }
      const outline = planFootprint(
        crossing.entry,
        crossing.exit,
        crossing.u,
        crossing.v,
        provision.shape,
        provision.sizeMm[0] / 2,
        provision.sizeMm[1] / 2,
        0,
        true,
      );
      const result = execute(current, 'add_slab_opening', { slabId: provision.hostId, boundary: outline }, ctx);
      const index = (result.data as { openingIndex?: number } | undefined)?.openingIndex;
      if (result.rejected === true || index === undefined) {
        refused.push(`${provision.id}: ${result.summary}`);
        continue;
      }
      current = result.document;
      realized.set(provision.id, { kind: 'slab_opening', hostId: provision.hostId, openingIndex: index });
    }
    if (realized.size === 0)
      return fail(
        'PEN_OPENING_REFUSED',
        refused.join('; '),
        chosen.map((provision) => provision.id),
      );
    const base = getPenetrations(current);
    const provisions = { ...base.provisions };
    for (const [id, realization] of realized) {
      const provision = own(provisions, id);
      if (provision !== undefined) provisions[id] = { ...provision, realized: realization };
    }
    const ids = [...realized.keys()];
    const slabs = [...realized.values()].filter((realization) => realization.kind === 'slab_opening').length;
    return {
      document: withPenetrations(current, { ...base, provisions }),
      summary: `Cut ${slabs} slab opening(s) and recorded ${ids.length - slabs} other realization(s) for ${ids.join(', ')}${refused.length > 0 ? `; not cut: ${refused.join('; ')}` : ''}.`,
      affected: ids,
      data: { realized: ids.map((id) => provisionRow(own(provisions, id) as Provision)), refused },
    };
  },
});
