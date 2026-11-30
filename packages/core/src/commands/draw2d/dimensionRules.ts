/** What each dimension kind may reference, and the shared resolution / validation of a dimension's references (add / associate). */

import type { DimensionEntity, Entity } from '../../model/types';
import { DIMENSION_FEATURES, DIMENSION_REFERENCE_COUNTS, MAX_DIMENSION_REF_INDEX, type DimensionRef } from '../../model/dimensionRef';
import { z } from '../schema';
import { type DimensionDrawing, DEFAULT_DIMENSION_OFFSET, dimensionDrawing } from '../../geometry/dimensionAnnotation';
import { resolveDimensionRef } from '../../geometry/dimensionRefs';

/** Referenced entity kinds and allowed entityIds counts per dimensionKind. */
export const DIMENSION_RULES: Record<string, { ids: readonly number[]; kinds: ReadonlySet<string> }> = {
  linear: { ids: DIMENSION_REFERENCE_COUNTS.linear, kinds: new Set(['line', 'point']) },
  aligned: { ids: DIMENSION_REFERENCE_COUNTS.aligned, kinds: new Set(['line', 'point']) },
  radial: { ids: DIMENSION_REFERENCE_COUNTS.radial, kinds: new Set(['circle', 'arc', 'ellipse']) },
  diameter: { ids: DIMENSION_REFERENCE_COUNTS.diameter, kinds: new Set(['circle', 'arc', 'ellipse']) },
  angular: { ids: DIMENSION_REFERENCE_COUNTS.angular, kinds: new Set(['line', 'point']) },
};

export const dimensionRefSchema = z.object({
  entityId: z.string().describe('Id of an existing entity the dimension measures.'),
  feature: z
    .enum(DIMENSION_FEATURES)
    .describe(
      "Which part of the entity is measured: 'self' the whole entity (a line measures from its midpoint, a circle / arc / ellipse by its radius); " +
        "'start' / 'end' an endpoint of a line, arc or polyline; 'vertex' vertex `index` of a polyline or corner `index` of a rectangle (0 = lower-left, counter-clockwise); " +
        "'center' the centre of a circle / arc / ellipse; 'edge' a line / circle / arc / ellipse itself, or edge `index` of a polyline / rectangle (edge i joins vertex i to i + 1).",
    ),
  index: z
    .number()
    .int()
    .min(0)
    .max(MAX_DIMENSION_REF_INDEX)
    .describe("Vertex / corner / edge number for feature 'vertex' and for 'edge' of a polyline or rectangle; ignored otherwise.")
    .optional(),
});

export interface DimensionInput {
  ids: string[];
  /** The geometry each reference resolved to, in order. */
  targets: Entity[];
  /** Present when the dimension is created / re-linked with feature refs. */
  refs?: DimensionRef[];
}

/**
 * Ids, counts and live geometry of a dimension's references; a failure message (prefixed by `command`) otherwise.
 * @failure missing entity, unresolvable feature / index, wrong count for `kind`, entityIds disagreeing with refs -> message
 */
export function resolveDimensionInput(
  doc: { entities: Readonly<Record<string, Entity>> },
  command: string,
  dimensionKind: string,
  entityIds: readonly string[] | undefined,
  refs: readonly DimensionRef[] | undefined,
): DimensionInput | string {
  const rule = DIMENSION_RULES[dimensionKind];
  if (rule === undefined)
    return `${command}: unknown dimensionKind '${dimensionKind}'. Must be one of: ${Object.keys(DIMENSION_RULES).join(', ')}.`;
  const ids = refs === undefined ? [...(entityIds ?? [])] : refs.map((ref) => ref.entityId);
  if (refs !== undefined && entityIds !== undefined && entityIds.join('\n') !== ids.join('\n'))
    return `${command}: entityIds [${entityIds.join(', ')}] disagree with refs [${ids.join(', ')}]; pass refs alone.`;
  if (ids.length === 0) return `${command}: entityIds (or refs) must be a non-empty array.`;
  if (!rule.ids.includes(ids.length))
    return `${command}: dimensionKind '${dimensionKind}' requires exactly ${rule.ids.join(' or ')} entityId(s), got ${ids.length}.`;
  const source = (id: string): Entity | undefined => (Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined);
  const targets: Entity[] = [];
  for (const [index, id] of ids.entries()) {
    const ref = refs?.[index];
    const resolved =
      ref === undefined
        ? (source(id) ?? `referenced entity '${id}' does not exist in the document.`)
        : resolveDimensionRef(source(id), ref);
    if (typeof resolved === 'string') return `${command}: ${ref === undefined ? '' : `reference ${index}: `}${resolved}`;
    targets.push(resolved);
  }
  return { ids, targets, ...(refs === undefined ? {} : { refs: [...refs] }) };
}

/** The drawing of `kind` over `targets`, or why they do not make that dimension (wrong kinds, parallel lines). */
export function checkDimensionTargets(
  command: string,
  kind: DimensionEntity['dimensionKind'],
  targets: readonly Entity[],
  offset: number = DEFAULT_DIMENSION_OFFSET,
): DimensionDrawing | string {
  const allowed = DIMENSION_RULES[kind]?.kinds;
  for (const target of targets) {
    if (allowed?.has(target.kind) === true) continue;
    return kind === 'radial' || kind === 'diameter'
      ? `${command}: ${kind} dimension requires a circle, arc, or ellipse entity; got '${target.kind}' (id: '${target.id}').`
      : `${command}: ${kind === 'angular' ? 'angular' : 'linear/aligned'} dimension requires line or point entities; entity '${target.id}' has kind '${target.kind}'.`;
  }
  if (kind === 'angular' && targets.length === 2 && targets.some((target) => target.kind !== 'line'))
    return `${command}: an angular dimension from 2 ids needs two line entities (use 3 ids for points).`;
  return (
    dimensionDrawing(kind, targets, offset) ?? `${command}: the two lines are parallel (or degenerate), so there is no angle to dimension.`
  );
}
