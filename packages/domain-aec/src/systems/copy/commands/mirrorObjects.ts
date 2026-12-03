/** `mirror_objects` (S3P-CPY-02, FR-S3P-41): mirror copy of a closed set with the mirror behaviour of each object. */

import { defineCommand, vec3, z } from '@core/commands/schema';
import type { CommandResult } from '@core/commands/types';
import { refuseCopy } from '../codes';
import { runCopy } from '../engine';
import { transformOf, unitNormal, type TransformSpec } from '../transform';
import { MAX_MAP_ENTRIES, objectIdsParam, refusal, resultOf, specMapParam, tagMapParam, withLinks } from './shared';

/**
 * @affects creates the mirror images (reflected positions and directions) of the set; the originals are untouched
 * @invariant p' = p - 2 ((p - q) . n) n and d' = d - 2 (d . n) n; equipment keeps a right-handed frame (a local axis is negated, nozzles and service ports follow) and is accepted only when its mirrored nozzle ports equal the reflected ports; valve stems and eccentric reducer flat sides are reflected; a template that cannot be mirrored (a handed or vendor body, platform clips) is listed in data.notMirrored and handled by fallback
 * @failure bad plane, unknown / ambiguous object, a run that does not derive, nothing mirrorable with fallback skip -> CPY_* refusal, document unchanged
 */
export const mirrorObjects = defineCommand({
  name: 'mirror_objects',
  description:
    'Mirror-copy a set of plant objects across a plane (point q on the plane, normal n): every point p becomes p - 2((p - q).n)n and every direction d becomes d - 2(d.n)n. The set is closed as for copy_objects_with_relationships (runs between mirrored equipment, supports, spaces attached ...). ' +
    'MIRROR BEHAVIOUR per object: equipment is mirrored (its nozzles and service ports reflected, verified against the reflected ports) when its template is symmetric - blocks, vertical / horizontal vessels, exchangers, tanks, pumps, air coolers, fired heaters, compressors, skids; ' +
    'a handed or vendor body (add_equipment_from_shape, add_designed_equipment with rotated or mesh parts, vessels with platform clips) is NOT mirrored: it is listed in data.notMirrored [{ object, kind, reason, handled }] and handled by fallback: skip (default: not created), rotate (same body, its axis mirrored) or copy (same orientation at the mirrored place). ' +
    'behaviours { id or tag: "mirror" | "rotate" | "copy" | "skip" } overrides one object. HVAC duct runs (with components, terminals) and electrical containment runs (with cables over copied runs) are mirrored like pipe runs. Valve stem directions and eccentric reducer flat sides are reflected, run points mirrored, the copied lines derive from their spec again (specMap swaps specs first, e.g. a handed spec). ' +
    'A plane that is not vertical mirrors the vertical axis, which equipment standing on its level cannot do (listed in notMirrored). Tags as in copy_objects_with_relationships (tagMap, naming rule, next free). ' +
    'Returns data = { created, newIds, newTags, mapping, openConnections, notMirrored, skipped, warnings }. Refusals: CPY_PLANE_INVALID, CPY_OBJECT_UNKNOWN, CPY_OBJECT_AMBIGUOUS, CPY_TAG_INVALID, CPY_COPY_FAILED, CPY_NOTHING_COPIED, CPY_SET_TOO_LARGE (more than 5000 objects in the closed set).',
  params: z.object({
    objectIds: objectIdsParam,
    plane: z
      .object({
        point: vec3('A point [x, y, z] on the mirror plane, document units.'),
        normal: vec3('Plane normal [nx, ny, nz] (any length, not zero), e.g. [1, 0, 0] for the plane x = point.x.'),
      })
      .describe('The mirror plane.'),
    tagMap: tagMapParam,
    specMap: specMapParam,
    behaviours: z
      .record(z.string(), z.enum(['mirror', 'rotate', 'copy', 'skip']))
      .optional()
      .describe(
        'Mirror behaviour per object id or tag: mirror (default), rotate (same body, mirrored axis), copy (same orientation, mirrored place), skip.',
      ),
    linked: z
      .boolean()
      .optional()
      .describe('true: the mirrored equipment, runs and supports follow their sources (linked copy); release_copy_links frees them.'),
    fallback: z
      .enum(['skip', 'rotate', 'copy'])
      .optional()
      .describe('What happens to an object that cannot be mirrored: skip (default, listed in notMirrored), rotate or copy.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    const normal = unitNormal(params.plane.normal);
    if (normal === null || !params.plane.point.every(Number.isFinite))
      return refuseCopy(
        doc,
        'mirror_objects',
        'CPY_PLANE_INVALID',
        'plane.normal must be a non-zero vector and plane.point finite',
        [],
        ['plane'],
      );
    if (Object.keys(params.tagMap ?? {}).length > MAX_MAP_ENTRIES || Object.keys(params.behaviours ?? {}).length > MAX_MAP_ENTRIES)
      return refuseCopy(
        doc,
        'mirror_objects',
        'CPY_TAG_INVALID',
        `tagMap / behaviours have more than ${MAX_MAP_ENTRIES} entries`,
        [],
        ['tagMap'],
      );
    const spec: TransformSpec = { kind: 'mirror', point: params.plane.point, normal };
    const run = runCopy({
      doc,
      ctx,
      objectIds: params.objectIds,
      transform: transformOf(spec),
      request: {
        tagMap: params.tagMap ?? {},
        specMap: params.specMap ?? {},
        behaviours: params.behaviours ?? {},
        fallback: params.fallback ?? 'skip',
      },
    });
    if (!run.ok) return refusal(doc, 'mirror_objects', run);
    if (params.linked !== true) return resultOf('mirror_objects', run.document, run, { links: [] });
    const { document, links } = withLinks(run.document, doc, run, spec);
    if (links.length === 0)
      return refuseCopy(
        doc,
        'mirror_objects',
        'CPY_LINK_INVALID',
        'linked copies follow equipment, runs and supports: none of these was mirrored',
        [],
        ['linked'],
      );
    return resultOf('mirror_objects', document, run, {
      links: links.map((link) => ({ kind: link.kind, replicaId: link.replicaId, sourceId: link.sourceId })),
    });
  },
});
