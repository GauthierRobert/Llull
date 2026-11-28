/** Stable refusals of scatter_on_surface (RV1 RV-M8) with the one-line fix each carries. */

import { tableRejection } from '../noop';

const REMEDIATION: Readonly<Record<string, string>> = {
  SCATTER_NO_SURFACE:
    'surfaceIds must name 3D entities with a mesh (find_entities); with maxSlopeDeg at least one triangle must face within that angle of +Z.',
  SCATTER_COMPONENT_UNKNOWN: 'Give the id of a Component with at least one entity (create_component returns it).',
  SCATTER_LIMIT: 'Ask for fewer points (count) or a lower density; at most 4,000,000 points over all scale buckets.',
  SCATTER_PARAMS_INVALID:
    'Give exactly one of count / density (> 0), seed as an integer 0..4294967295, minDistance > 0, scaleRange [min, max] with 0 < min <= max, scaleBuckets 1..8, an existing layerId.',
};

export const scatterRejection = tableRejection(REMEDIATION);
