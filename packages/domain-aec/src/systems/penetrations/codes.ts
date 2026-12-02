/** Stable refusal and finding codes of the penetration commands (SVC-M4) with their one-line fixes. Finding codes are the generic systems-pack ones (`SVC_*`, systems 03 §4). */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  PEN_UNITS_UNSUPPORTED: 'Penetrations work in a mm document: set_units mm.',
  PEN_NO_CROSSING:
    'No unopened crossing matches: find_penetrations lists the crossings (source, host, status); widen sourceIds / hostIds or move the service.',
  PEN_SOURCE_UNKNOWN:
    'Pass ids of pipe runs, duct runs, containment runs or legacy pipe / tray elements (find_penetrations lists the sources that cross hosts).',
  PEN_HOST_UNKNOWN: 'Pass ids of slabs, walls, gratings or steel members.',
  PEN_PROVISION_UNKNOWN: 'Pass ids of provisions made by request_provision (find_penetrations lists them with status).',
  PEN_STATUS_TRANSITION:
    'Allowed: requested -> approved | rejected; approved -> built | rejected | requested; rejected -> requested; built is final.',
  PEN_NOT_APPROVED: 'Only approved provisions are cut: set_provision_status approved first, or pass includeRequested.',
  PEN_OPENING_REFUSED:
    'The host refused the opening (outside the slab, touching an edge or another opening): move the service or cut it by hand with add_slab_opening.',
  PEN_NO_RATING: 'Give ratingMin > 0 (minutes) and a product name.',
};

export const refusePenetrations = tableRejection(REMEDIATION);

export const FINDING_CODES = ['SVC_UNOPENED_CROSSING', 'SVC_FIRESTOP_RATING', 'SVC_PROVISION_ORPHAN', 'SVC_PROVISION_STALE'] as const;
export type PenetrationFindingCode = (typeof FINDING_CODES)[number];
