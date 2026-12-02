/** Stable refusal codes of the fireproofing commands (FR-S3P-17) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  FPR_UNITS_UNSUPPORTED: 'Fireproofing works in a mm document: set_units mm.',
  FPR_NO_TARGET:
    'Give memberIds (steel member or vessel equipment ids) and / or a rule { profileFamily?, memberType? } that matches at least one member.',
  FPR_HOST_UNKNOWN:
    'Name steel members (add_steel_member ids) or parametric vessels with a skirt or legs (add_vessel); a vessel with another support has nothing to wrap.',
  FPR_ZONE_EMPTY:
    'zoneTopMm is the highest fireproofed elevation (world z, grade = 0): raise it above the host base, or omit it for the whole host.',
  FPR_RECORD_UNKNOWN: 'Pass ids of fireproofing records (fireproofing_takeoff lists them) or hostIds of protected members.',
};

export const refuseFireproofing = tableRejection(REMEDIATION);
