/** Stable refusal codes of the conveyor and chute commands (gap 12 S3P-CIV-03) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  CNV_UNITS_UNSUPPORTED: 'Conveyors are modelled in mm: set the document units to mm (set_units) first.',
  CNV_WIDTH_INVALID: 'Use a standard belt width (ISO 251: 300 .. 2400 mm; CEMA: 457 .. 2438 mm): see the beltWidthMm parameter.',
  CNV_PARAM_INVALID:
    'Give positive lengths, radii, angles, speed and pulley diameters, a troughing angle of 0, 20, 25, 30, 35 or 45 degrees and a known material.',
  CNV_PATH_INVALID:
    'Fix the sections: positive straight lengths and curve radii / angles, and a slope that stays within +-89 degrees through every curve.',
  CNV_UNKNOWN: 'Pass the id or mark of an existing conveyor (add_belt_conveyor returns it; check_conveyor lists them all).',
  CNV_MARK_DUPLICATE: 'Another conveyor already has this mark: pick a free one or omit it for CV-<n>.',
  CNV_HAS_CHUTES: 'Delete the transfer chutes first (delete_transfer_chute), or pass cascade true to delete them with the conveyor.',
  CHT_UNKNOWN: 'Pass the id or mark of an existing transfer chute (check_conveyor lists them).',
  CHT_CONVEYOR_UNKNOWN: 'Pass the id or mark of the conveyor whose head discharges into the chute.',
  CHT_RECEIVER_UNKNOWN: 'Pass the id or mark of an existing receiving conveyor, or a target point.',
  CHT_TARGET_ABOVE: 'The receiver surface must be below the head pulley: lower the receiver or raise the head.',
  CHT_PARAM_INVALID:
    'Give a positive chute width, depth, maximum drop and maximum impact angle, and exactly one receiver (a conveyor with alongMm, or a point).',
};

export const refuse = tableRejection(REMEDIATION);
