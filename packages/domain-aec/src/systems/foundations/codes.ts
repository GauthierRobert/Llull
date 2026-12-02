/** Stable refusal codes of the equipment foundation command (gap 12 S3P-M8, FR-S3P-15) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  EQF_EQUIPMENT_UNKNOWN:
    'Pass the tag or element id of existing equipment (equipment_ports or building_schedule kind equipment list them).',
  EQF_PARAM_INVALID: 'Give edgeMm >= 0, heightMm > 0, boltInsetMm >= 0, groutMm >= 0, minMassRatio > 0 and densityKgM3 > 0.',
  EQF_FOOTPRINT: 'The equipment has no plan footprint (size 0): set its size or weight with update_equipment or recreate it.',
  EQF_MASS_RATIO:
    "Raise heightMm or edgeMm (more concrete) or lower minMassRatio only on the engineer's instruction: rotating equipment wants a block heavier than minMassRatio x the machine.",
  EQF_WEIGHT_UNKNOWN:
    'Give the equipment a weight (weightKg of its add_* command, update_equipment): the mass ratio cannot be judged without it.',
  EQF_NO_FOUNDATION: 'Add the foundation first: add_equipment_foundation for this equipment.',
  EQF_BEARING: 'Enlarge the plan (edgeMm) or give a lower load: the bearing pressure exceeds soilBearingKpa.',
};

export const refuse = tableRejection(REMEDIATION);
