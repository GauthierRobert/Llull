/** Stable refusals of the measurement commands (EN7) with the one-line fix each carries. */

import { tableRejection } from '../noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  MSR_REFS:
    'distance: 2 refs; angle: 2 line refs or 3 locations (vertex, arm1, arm2); area, perimeter, radius, point: 1 ref. A ref is {entityId} or {point:[x,y,z]}.',
  MSR_REF_UNKNOWN: 'Name existing entity ids (find_entities) or give fixed points {point:[x,y,z]}.',
  MSR_INVALID:
    'The references must be measurable now: area needs a closed shape or sheet, perimeter a 2D outline, radius a circle / arc / sphere / cylinder, angle two lines.',
  MSR_LIMIT: 'Delete measurements (delete_measurement) before adding more.',
  MSR_UNKNOWN: 'list_measurements shows the stored measurement ids.',
};

export const measurementRejection = tableRejection(REMEDIATION);
