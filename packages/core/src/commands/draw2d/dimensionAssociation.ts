/**
 * Associative dimensions (EN5): re-link a dimension to parts of entities (vertex, endpoint, centre, edge), freeze it to its last points,
 * and report which dimensions lost a reference. The measurement itself is evaluated on read (`geometry/dimensionRefs`), never rewritten.
 */

import type { CadDocument, DimensionEntity, Entity } from '../../model/types';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed, noop } from '../noop';
import { replaceEntitiesById } from '../entity/entityOps';
import { DEFAULT_DIMENSION_OFFSET, dimensionDrawing, dimensionText, dimensionStyleOf } from '../../geometry/dimensionAnnotation';
import { describeRef, dimensionHealth, resolveDimensionTargets, snapshotAnchors } from '../../geometry/dimensionRefs';
import { checkDimensionTargets, dimensionRefSchema, resolveDimensionInput } from './dimensionRules';

const dimensionOf = (doc: CadDocument, id: string): DimensionEntity | string => {
  const entity = Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined;
  return entity?.kind === 'dimension'
    ? entity
    : `'${id}' is ${entity === undefined ? 'not in the document' : `a ${entity.kind}, not a dimension`}.`;
};

const sourcesOf = (doc: CadDocument, dimension: DimensionEntity): Array<Entity | undefined> =>
  dimension.entityIds.map((id) => (Object.hasOwn(doc.entities, id) ? doc.entities[id] : undefined));

/**
 * @affects sets `entityIds`, `refs` and `anchors` (world-space) of one dimension and resets its position / rotation to zero; affected = [id]
 * @invariant refs.length matches the dimension's kind; the anchors are the geometry the refs resolve to now
 * @failure id missing / not a dimension, a ref that does not resolve (missing entity, feature or index), wrong count or kind for the dimension, parallel angular lines -> no-op, affected:[]
 */
export const associateDimension = defineCommand({
  name: 'associate_dimension',
  description:
    'Re-link an existing dimension (id from add_dimension) to parts of entities: `refs` [{ entityId, feature, index? }] with feature self | start | end | vertex | center | edge ' +
    '(e.g. { entityId: polyline, feature: "vertex", index: 2 }, { entityId: rectangle, feature: "edge", index: 0 }, { entityId: circle, feature: "center" }). ' +
    'The count follows the dimension kind (linear / aligned 2, radial / diameter 1, angular 2 or 3). The dimension then follows those parts when the entities are moved, scaled or ' +
    'edited. Use it to repair a dimension reported broken by check_dimensions, to switch a whole-entity dimension to vertex references, or to refresh its stored last points.',
  params: z.object({
    id: z.string().describe('Id of the dimension entity.'),
    refs: z.array(dimensionRefSchema).describe('New references, in measurement order (same order as add_dimension entityIds).'),
  }),
  run: (doc, { id, refs }): CommandResult => {
    const dimension = dimensionOf(doc, id);
    if (typeof dimension === 'string') return noop(doc, `associate_dimension: ${dimension}`);
    const input = resolveDimensionInput(doc, 'associate_dimension', dimension.dimensionKind, undefined, refs);
    if (typeof input === 'string') return noop(doc, input);
    const drawing = checkDimensionTargets(
      'associate_dimension',
      dimension.dimensionKind,
      input.targets,
      dimension.offset ?? DEFAULT_DIMENSION_OFFSET,
    );
    if (typeof drawing === 'string') return noop(doc, drawing);
    const next: DimensionEntity = {
      ...dimension,
      entityIds: input.ids,
      refs: [...refs],
      anchors: snapshotAnchors(input.targets) ?? [],
      position: [0, 0, 0],
      rotation: [0, 0, 0],
    };
    return changed(
      replaceEntitiesById(doc, [next]),
      `associate_dimension: ${id} now follows ${refs.map(describeRef).join(' / ')} (value ${drawing.value.toFixed(doc.displayPrecision)}).`,
      [id],
    );
  },
});

/**
 * @affects clears `refs`, sets `entityIds: []` and `anchors` = the world geometry the dimension draws now, resets position / rotation to zero; affected = [id]
 * @invariant the drawn dimension does not change; it no longer follows any entity and is never reported broken
 * @failure id missing / not a dimension, a reference with no live geometry and no anchor -> no-op, affected:[]
 */
export const dissociateDimension = defineCommand({
  name: 'dissociate_dimension',
  description:
    'Detach a dimension from the geometry it measures: it keeps its current points and value as fixed anchors and no longer follows edits (a stand-alone dimension). ' +
    'Also the way to accept a dimension that check_dimensions reports broken after its geometry was deleted. associate_dimension links it again.',
  params: z.object({ id: z.string().describe('Id of the dimension entity.') }),
  run: (doc, { id }): CommandResult => {
    const dimension = dimensionOf(doc, id);
    if (typeof dimension === 'string') return noop(doc, `dissociate_dimension: ${dimension}`);
    const targets = resolveDimensionTargets(sourcesOf(doc, dimension), dimension);
    const complete = targets.filter((target): target is Entity => target !== null);
    const anchors = complete.length === targets.length ? snapshotAnchors(complete) : null;
    if (anchors === null || anchors.length === 0)
      return noop(doc, `dissociate_dimension: dimension ${id} has no live geometry or stored points to keep.`);
    const { refs: _refs, ...rest } = dimension;
    const next: DimensionEntity = { ...rest, entityIds: [], anchors, position: [0, 0, 0], rotation: [0, 0, 0] };
    return changed(
      replaceEntitiesById(doc, [next]),
      `dissociate_dimension: ${id} is now a stand-alone dimension on ${anchors.length} fixed point set(s).`,
      [id],
    );
  },
});

/**
 * @affects none (query); data = { dimensions: [{ id, dimensionKind, associative, problems, value, text }], broken: ids }
 * @invariant associative is 'live' (every reference resolves), 'broken' (a reference is gone: the last points are drawn) or 'free' (dissociated)
 * @failure an id that is not a dimension -> no-op with the reason
 */
export const checkDimensions = defineCommand({
  name: 'check_dimensions',
  annotations: { readOnly: true },
  description:
    'Report the associativity of dimensions: for each one `live` (its references resolve; the value follows the geometry), `broken` (a referenced entity was deleted, ' +
    'or its kind / vertex / edge no longer fits; the dimension keeps drawing its last stored points) or `free` (dissociated), with the reasons, the current value and text. ' +
    'Omit `ids` to check every dimension. Repair a broken one with associate_dimension (new refs) or dissociate_dimension (keep it as fixed points).',
  params: z.object({ ids: z.array(z.string()).describe('Dimension ids to check. Omit for every dimension in the document.').optional() }),
  run: (doc, { ids }): CommandResult => {
    const dimensions: DimensionEntity[] = [];
    for (const id of ids ?? doc.order) {
      const found = dimensionOf(doc, id);
      if (typeof found !== 'string') dimensions.push(found);
      else if (ids !== undefined) return noop(doc, `check_dimensions: ${found}`);
    }
    const rows = dimensions.map((dimension) => {
      const health = dimensionHealth(dimension, sourcesOf(doc, dimension));
      const style = dimensionStyleOf(doc, dimension);
      const drawing = dimensionDrawing(
        dimension.dimensionKind,
        resolveDimensionTargets(sourcesOf(doc, dimension), dimension),
        dimension.offset ?? DEFAULT_DIMENSION_OFFSET,
      );
      return {
        id: dimension.id,
        dimensionKind: dimension.dimensionKind,
        associative: health.associative,
        problems: health.problems,
        value: drawing === null ? null : drawing.value,
        text: drawing === null ? null : dimensionText(dimension, drawing.value, doc.displayPrecision, style),
      };
    });
    const broken = rows.filter((row) => row.associative === 'broken').map((row) => row.id);
    const free = rows.filter((row) => row.associative === 'free').length;
    return {
      document: doc,
      summary:
        `check_dimensions: ${rows.length} dimension(s): ${rows.length - broken.length - free} live, ${free} free, ${broken.length} broken` +
        (broken.length === 0
          ? '.'
          : `: ${rows
              .filter((row) => row.associative === 'broken')
              .map((row) => `${row.id} (${row.problems.join('; ')})`)
              .join(' | ')}.`),
      affected: [],
      data: { dimensions: rows, broken },
    };
  },
});
