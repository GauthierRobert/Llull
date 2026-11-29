/** Load-time checks of a dimension's associative fields (`refs`, `anchors`); renderers and exports read them unguarded. */

import { isRecord } from '../../lib/isRecord';
import { isFiniteNumber } from '../../lib/isFiniteNumber';
import { DIMENSION_ANCHOR_SHAPES, DIMENSION_REFERENCE_COUNTS, DIMENSION_FEATURES, MAX_DIMENSION_REF_INDEX } from '../../model/dimensionRef';

const FEATURES: ReadonlySet<unknown> = new Set(DIMENSION_FEATURES);
const SHAPES: ReadonlySet<unknown> = new Set(DIMENSION_ANCHOR_SHAPES);

const isPoint3 = (value: unknown): boolean => Array.isArray(value) && value.length === 3 && value.every(isFiniteNumber);

function refProblem(ref: unknown, entityId: unknown, index: number): string | null {
  if (!isRecord(ref)) return `refs[${index}] must be an object`;
  if (ref['entityId'] !== entityId) return `refs[${index}].entityId must equal entityIds[${index}]`;
  if (!FEATURES.has(ref['feature'])) return `refs[${index}].feature must be ${DIMENSION_FEATURES.join(' | ')}`;
  const at = ref['index'];
  return at === undefined || (Number.isInteger(at) && (at as number) >= 0 && (at as number) <= MAX_DIMENSION_REF_INDEX)
    ? null
    : `refs[${index}].index must be an integer 0..${MAX_DIMENSION_REF_INDEX}`;
}

function anchorProblem(anchor: unknown, index: number, radial: boolean): string | null {
  if (!isRecord(anchor) || !SHAPES.has(anchor['shape'])) return `anchors[${index}].shape must be ${DIMENSION_ANCHOR_SHAPES.join(' | ')}`;
  if ((anchor['shape'] === 'circle') !== radial)
    return `anchors[${index}].shape must be ${radial ? 'circle' : 'point or segment'} for a ${radial ? 'radial / diameter' : 'linear / aligned / angular'} dimension`;
  const ok =
    anchor['shape'] === 'point'
      ? isPoint3(anchor['at'])
      : anchor['shape'] === 'segment'
        ? isPoint3(anchor['from']) && isPoint3(anchor['to'])
        : isPoint3(anchor['center']) && isFiniteNumber(anchor['radius']) && anchor['radius'] > 0;
  return ok ? null : `anchors[${index}] has missing or non-finite coordinates (or a radius <= 0)`;
}

/** First problem of `refs` / `anchors` on a raw dimension record (dimensionKind and entityIds already validated), else null. */
export function dimensionRefProblem(v: Record<string, unknown>): string | null {
  const ids = v['entityIds'] as readonly unknown[];
  const counts: readonly number[] = DIMENSION_REFERENCE_COUNTS[v['dimensionKind'] as keyof typeof DIMENSION_REFERENCE_COUNTS];
  const { refs, anchors } = v;
  if (refs !== undefined) {
    if (!Array.isArray(refs) || refs.length !== ids.length) return 'refs must be an array with one entry per entityIds element';
    for (const [index, ref] of refs.entries()) {
      const problem = refProblem(ref, ids[index], index);
      if (problem !== null) return problem;
    }
  }
  if (anchors === undefined) return null;
  const allowed: readonly number[] = ids.length > 0 ? [ids.length] : counts;
  if (!Array.isArray(anchors) || !allowed.includes(anchors.length))
    return `anchors must be an array with one shape per reference (${allowed.join(' or ')})`;
  const radial = v['dimensionKind'] === 'radial' || v['dimensionKind'] === 'diameter';
  for (const [index, anchor] of anchors.entries()) {
    const problem = anchorProblem(anchor, index, radial);
    if (problem !== null) return problem;
  }
  return null;
}
