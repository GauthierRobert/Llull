/** Stable refusal codes of the steel connection commands (FR-S3P-48) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  SCN_UNITS_UNSUPPORTED: 'Connections work in a mm document: set_units mm.',
  SCN_MEMBER_UNKNOWN: 'Pass ids of steel members (add_steel_member ids, e.g. "member-3").',
  SCN_NO_NODE: 'No member end lies within toleranceMm of another member axis: raise toleranceMm or move the member (update_steel_member).',
  SCN_NO_MEMBER: 'Give memberIds, or have steel members in the document.',
  SCN_LEVEL_MISMATCH: 'A member and its support must be on the same level.',
  SCN_KIND_UNSUITABLE:
    'The node does not suit that kind: splice = collinear end-to-end, gusset = brace, shear_clip / fin_plate = a non-collinear member framing into another.',
  SCN_SEAT_UNSUPPORTED:
    'A seated connection needs the support to be below the member end: the support top must be at or under the member end.',
  SCN_SPLIT_INVALID: 'Give at (distances along the member, 0 < d < length, mm) and / or atNodes true with other members touching the axis.',
  SCN_CONNECTION_UNKNOWN: 'Pass ids of steel connections (list them with steel_connection_takeoff).',
  SCN_MOVE_REFUSED: 'The member update was refused: see the reason, or connect with type axis_along.',
};

export const refuseConnections = tableRejection(REMEDIATION);
