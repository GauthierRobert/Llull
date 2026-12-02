/** Stable codes of the trench commands and findings (S3P-M11, FR-S3P-49) with their one-line fixes. */

import { tableRejection } from '@core/commands/noop';

export const TRENCH_REMEDIATION: Readonly<Record<string, string>> = {
  TRN_PATH_INVALID:
    'Give 2 or more distinct plan points and one radius per interior point (0 = sharp corner); a curve needs tangents long enough for its radius.',
  TRN_SECTION_INVALID:
    'Give a rectangular section with sideSlope omitted or 0, or a trapezoidal one with sideSlope > 0 (horizontal per 1 vertical, at most 10), bottomWidth > 0; a carrier and its surround must fit the bottom width.',
  TRN_DEPTH_INVALID: 'Put startInvert and endInvert (the trench bottom) below groundElevation.',
  TRN_UNKNOWN: 'Pass the id of a trench made by add_trench (trench_quantities lists them).',
  TRN_CONTAINED_UNKNOWN:
    'List ids of runs or elements that exist: pipe, duct, containment run ids, building element ids, civil pipe / manhole ids.',
  TRN_COVER_LOW:
    'Deepen the trench (lower the inverts), raise the minimum only with a reason, or shrink the bedding / carrier: update_trench.',
  TRN_CONTAINED_MISSING: 'A run or element listed in contains no longer exists: remove it with update_trench { contains } or re-create it.',
};

export const refuseTrench = tableRejection(TRENCH_REMEDIATION);
