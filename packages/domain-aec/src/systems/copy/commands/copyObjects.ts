/** `copy_objects_with_relationships` (S3P-CPY-01, FR-S3P-40): copy a closed set of plant objects with their relationships. */

import { defineCommand, looseVec2, looseVec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCopy } from '../codes';
import { getBuilding } from '../../../building/model';
import { runCopy } from '../engine';
import { signatureOf } from '../links';
import { getCopy, withCopy } from '../model';
import { copyTransform } from '../transform';
import { MAX_MAP_ENTRIES, objectIdsParam, refusal, resultOf, specMapParam, tagMapParam } from './shared';

const finite3 = (v: readonly number[]): boolean => v.length === 3 && v.every(Number.isFinite);

/**
 * @affects creates the copies (equipment with nozzles, service ports, foundation, constraint, plant object; lines and runs between copied equipment; supports, members, trays, spaces, fireproofing, provisions ...) and everything they derive; the originals are untouched
 * @invariant p' = origin + Rz(rotation)(p - origin) + offset for every point, d' = Rz(rotation) d for every direction; relationships inside the set are re-targeted to the copies; connections leaving the set are reported in data.openConnections, never silently kept pointing at the originals; one step
 * @failure unknown / ambiguous object, bad number, tagMap naming a tag that is in use or not in the set, a run that does not derive in the copy -> CPY_* refusal, document unchanged
 */
export const copyObjectsWithRelationships = defineCommand({
  name: 'copy_objects_with_relationships',
  description:
    'Copy a set of plant objects by a translation (offset) and an optional rotation about a vertical axis, KEEPING THEIR RELATIONSHIPS (the S3D paste with re-targeted relationships): equipment is cloned with its nozzles, service ports, foundation, placement constraint (when its reference is copied too) and plant object; ' +
    'a routed line is created again (new line number) and its runs are copied with their valves, reducers and branches, the ends re-targeted to the copied nozzles; supports and trapezes on copied runs, steel members, trays, footings, spaces (attached ones follow their copied host), fireproofing and penetration provisions between copied objects come along. ' +
    'The set is closed automatically (see objectIds); every connection that leaves the set is listed in data.openConnections [{ relation, inside, outside, direction }] (a run from a copied nozzle to equipment that was not copied, a support whose member is outside) and the copy is left open there. ' +
    'Tags: tagMap { old: new }, else the naming rule of the object class (define_tag_grammar), else the next free tag (P-101 -> P-102). specMap swaps pipe specs of the copied lines. ' +
    'linked true makes each copied EQUIPMENT a replica that follows its source (a change of the source body, nozzles or template is applied to the replica again; its place, tag and orientation are its own) - release_copy_links frees it. ' +
    'Returns data = { created [{ kind, from, id, tag }], newIds, newTags, mapping [{ from, to }], openConnections, skipped, warnings, links }. Refusals: CPY_OBJECT_UNKNOWN, CPY_OBJECT_AMBIGUOUS, CPY_TRANSFORM_INVALID, CPY_TAG_INVALID, CPY_COPY_FAILED, CPY_NOTHING_COPIED, CPY_LINK_INVALID.',
  params: z.object({
    objectIds: objectIdsParam,
    offset: looseVec3(
      'Translation [dx, dy, dz] in document units; [dx, dy] means dz = 0. Equipment only moves vertically to a level that exists at the shifted elevation. Default [0, 0, 0].',
    ).optional(),
    rotationDeg: z
      .number()
      .optional()
      .describe(
        'Rotation of the copy about a vertical axis through rotationCentre, degrees counter-clockwise seen from above, applied before the offset. Default 0.',
      ),
    rotationCentre: looseVec2('Plan point [x, y] the rotation turns about. Default [0, 0].').optional(),
    tagMap: tagMapParam,
    specMap: specMapParam,
    linked: z.boolean().optional().describe('true: copied equipment follows its source (linked copy); other objects are copied once.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const given = params.offset ?? [0, 0, 0];
    const offset = (given as readonly number[]).length === 2 ? [given[0], given[1], 0] : given;
    const centre = params.rotationCentre ?? [0, 0];
    const rotation = ((params.rotationDeg === undefined ? 0 : params.rotationDeg) * Math.PI) / 180;
    if (!finite3(offset) || centre.length !== 2 || !centre.every(Number.isFinite) || !Number.isFinite(rotation))
      return refuseCopy(
        doc,
        'copy_objects_with_relationships',
        'CPY_TRANSFORM_INVALID',
        'offset must be [dx, dy, dz?], rotationCentre [x, y] and rotationDeg a number, all finite',
        [],
        ['offset'],
      );
    if (Object.keys(params.tagMap ?? {}).length > MAX_MAP_ENTRIES)
      return refuseCopy(
        doc,
        'copy_objects_with_relationships',
        'CPY_TAG_INVALID',
        `tagMap has more than ${MAX_MAP_ENTRIES} entries`,
        [],
        ['tagMap'],
      );
    const run = runCopy({
      doc,
      ctx,
      objectIds: params.objectIds,
      transform: copyTransform([offset[0] as number, offset[1] as number, offset[2] as number], rotation, [
        centre[0] as number,
        centre[1] as number,
        0,
      ]),
      request: { tagMap: params.tagMap ?? {}, specMap: params.specMap ?? {}, behaviours: {}, fallback: 'skip' },
    });
    if (!run.ok) return refusal(doc, 'copy_objects_with_relationships', run);
    if (params.linked !== true) return resultOf('copy_objects_with_relationships', run.document, run, { links: [] });
    const equipment = run.created.filter((item) => item.kind === 'equipment');
    if (equipment.length === 0)
      return refuseCopy(
        doc,
        'copy_objects_with_relationships',
        'CPY_LINK_INVALID',
        'linked copies follow equipment: no equipment was copied',
        [],
        ['linked'],
      );
    const slice = getCopy(run.document);
    const added = equipment.flatMap((item) => {
      const source = getBuilding(doc).elements[item.from];
      return source?.category === 'equipment'
        ? [{ id: item.id, sourceId: item.from, replicaId: item.id, flip: run.flips.get(item.id) ?? null, signature: signatureOf(source) }]
        : [];
    });
    const linked = withCopy(run.document, {
      ...slice,
      links: { ...slice.links, ...Object.fromEntries(added.map((link) => [link.id, link])) },
      linkOrder: [...slice.linkOrder, ...added.map((link) => link.id)],
    });
    return resultOf('copy_objects_with_relationships', linked, run, {
      links: added.map((link) => ({ replicaId: link.replicaId, sourceId: link.sourceId })),
    });
  },
});
