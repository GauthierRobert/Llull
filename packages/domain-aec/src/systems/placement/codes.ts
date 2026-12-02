/** Stable refusal codes of the equipment placement commands (gap 12 S3P-EQP-10) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  EPC_EQUIPMENT_UNKNOWN: 'Pass the tag or element id of existing equipment.',
  EPC_REFERENCE_UNKNOWN:
    'Name an existing reference: a radial grid line and circle (add_radial_grid), a steel member id / mark, another equipment tag, or a port "<tag>:<mark>" (equipment_ports).',
  EPC_REFERENCE_INVALID:
    'Give exactly one of grid, member, equipment or port, with the fields of that kind (a grid needs angleDeg or angleLabel and radiusMm).',
  EPC_CYCLE:
    'The reference is placed relative to this equipment (directly or through other constraints): choose a reference that does not depend on it.',
  EPC_NO_CONSTRAINT: 'The equipment has no placement constraint (place_equipment_relative creates one).',
};

export const refuse = tableRejection(REMEDIATION);
