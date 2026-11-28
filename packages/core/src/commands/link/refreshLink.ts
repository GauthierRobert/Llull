/** refresh_link — re-read a linked document and replace its snapshot, keeping placement and overrides (RV1 RV-M5). */

import { type Entity, type InstanceEntity, type Vec3 } from '../../model/types';
import { MM_PER_UNIT } from '../../model/units';
import type { DocumentLink } from '../../model/documentLink';
import type { CommandResult } from '../types';
import { defineCommand, z } from '../schema';
import { changed } from '../noop';
import { currentContext } from '../context';
import { UNIT_SCALE } from '../../geometry/instanceExpansion';
import { refuseLink } from './refusal';
import { isLinkSource, openLinkSource } from './source';
import { linkLimitProblem, snapshotDocument, snapshotTriangleCount, tileSnapshot } from './snapshot';
import { withLink } from './overrides';

const COMMAND = 'refresh_link';

const sameEntity = (a: Entity, b: Entity): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * @affects [instanceId] — the link instance; replaces the link's components and its source / tiles facts
 * @invariant the instance keeps its placement (a change of source units rescales it by the ratio of the old and new unit); overrides stay, hiddenEntityIds that no longer exist are dropped
 * @invariant component ids are re-minted the same way link_document does (main id kept, nested ids `<mainId>.<sourceComponentId>`)
 * @invariant kernel-optional: a recipe-storage (v4) source needs ctx.kernel to be read, else LINK_SOURCE_INVALID
 * @failure unknown linkId -> LINK_NOT_FOUND; neither / both of fileKey and text -> LINK_PARAM_INVALID; unreadable source -> LINK_SOURCE_UNAVAILABLE; invalid source -> LINK_SOURCE_INVALID; over 1000000 triangles or 100000 expanded leaf entities -> LINK_LIMIT
 */
export const refreshLink = defineCommand({
  name: COMMAND,
  annotations: { kernelOptional: true },
  description:
    'Re-read a linked document and replace its read-only snapshot with the new content: placement, visibility, appearance override and still-valid hidden members are kept. ' +
    'Give exactly one of fileKey (sha256 of the new file in the mesh asset store; the CLI `file=PATH` fills it) or text. ' +
    'Returns data { added, removed, changed } (entity ids of the main component) and the instance id in affected. Refusals: LINK_NOT_FOUND, LINK_PARAM_INVALID, LINK_SOURCE_UNAVAILABLE, LINK_SOURCE_INVALID, LINK_LIMIT (more than 1000000 triangles).',
  params: z.object({
    linkId: z.string().describe('Id of the link to refresh (list_links).'),
    fileKey: z.string().optional().describe('sha256 of the new .llull file in the mesh asset store. Give exactly one of fileKey or text.'),
    text: z.string().optional().describe('The new .llull document JSON. Give exactly one of fileKey or text.'),
    path: z
      .string()
      .optional()
      .describe(
        'New provenance path of the file. Default: the previous one. CLI: `path=PATH` without file= / fileKey / text also imports that file and fills fileKey; give fileKey or text as well to record the path only.',
      ),
  }),
  run: (doc, params, ctx): CommandResult => {
    const link: DocumentLink | undefined = Object.hasOwn(doc.links ?? {}, params.linkId) ? doc.links?.[params.linkId] : undefined;
    if (link === undefined)
      return refuseLink(doc, COMMAND, 'LINK_NOT_FOUND', `no link '${params.linkId}'`, { ids: [params.linkId], path: 'linkId' });
    const source = openLinkSource(doc, COMMAND, params, ctx);
    if (!isLinkSource(source)) return source;
    const snapshot = snapshotDocument(source.document, link.id, link.componentId, link.name);
    if (typeof snapshot === 'string') return refuseLink(doc, COMMAND, 'LINK_SOURCE_INVALID', snapshot, { ids: [link.id] });
    if (snapshot.entities === 0)
      return refuseLink(doc, COMMAND, 'LINK_SOURCE_INVALID', 'the document holds no 3D entity (solid, mesh, instance or sheet) to link', {
        ids: [link.id],
      });
    const oldMain = doc.components[link.componentId];
    const newMain = snapshot.components[link.componentId];
    const before = oldMain?.entities ?? {};
    const after = newMain?.entities ?? {};
    const added = Object.keys(after).filter((id) => !Object.hasOwn(before, id));
    const removed = Object.keys(before).filter((id) => !Object.hasOwn(after, id));
    const changedIds = Object.keys(after).filter(
      (id) => Object.hasOwn(before, id) && !sameEntity(before[id] as Entity, after[id] as Entity),
    );
    const context = ctx ?? currentContext();
    const triangles = snapshotTriangleCount(snapshot.components, link.componentId, context.meshAssets);
    const overLimit = linkLimitProblem(triangles);
    if (overLimit !== null) return refuseLink(doc, COMMAND, 'LINK_LIMIT', overLimit, { ids: [link.id] });
    const tiled = tileSnapshot(snapshot.components, link.componentId, triangles, context.meshTiles, context.meshAssets);
    const components = Object.fromEntries(Object.entries(doc.components).filter(([, component]) => component.linkId !== link.id));
    const instance = doc.entities[link.instanceId] as InstanceEntity;
    const ratio = MM_PER_UNIT[source.document.units] / MM_PER_UNIT[link.source.units];
    const oldScale = instance.scale ?? UNIT_SCALE;
    const scale: Vec3 = ratio === 1 ? oldScale : [oldScale[0] * ratio, oldScale[1] * ratio, oldScale[2] * ratio];
    const hidden = (link.overrides.hiddenEntityIds ?? []).filter((id) => Object.hasOwn(after, id));
    const { hiddenEntityIds: _dropped, ...keptOverrides } = link.overrides;
    const refreshed: DocumentLink = {
      id: link.id,
      name: link.name,
      source: {
        path: params.path ?? link.source.path,
        key: source.key,
        units: source.document.units,
        entities: snapshot.entities,
        triangles,
      },
      componentId: link.componentId,
      instanceId: link.instanceId,
      overrides: { ...keptOverrides, ...(hidden.length === 0 ? {} : { hiddenEntityIds: hidden }) },
      ...(tiled.tiles === undefined ? {} : { tiles: tiled.tiles }),
    };
    const next = withLink(
      {
        ...doc,
        components: { ...components, ...snapshot.components },
        entities: { ...doc.entities, [link.instanceId]: ratio === 1 ? instance : { ...instance, scale } },
      },
      refreshed,
    );
    const droppedHidden = (link.overrides.hiddenEntityIds ?? []).length - hidden.length;
    const notes = [
      ...(droppedHidden > 0 ? [`${droppedHidden} hidden member id(s) no longer exist and were dropped`] : []),
      ...tiled.warnings.map((warning) => `${warning.code}: ${warning.message}`),
    ];
    return {
      ...changed(
        next,
        `refresh_link: '${link.name}' (${link.id}) re-read: ${added.length} added, ${removed.length} removed, ${changedIds.length} changed; ${snapshot.entities} entities, ${triangles} triangles.${notes.length === 0 ? '' : ` ${notes.join('; ')}.`}`,
        [link.instanceId],
      ),
      data: { linkId: link.id, added, removed, changed: changedIds, triangles, tiled: tiled.tiles !== undefined, warnings: tiled.warnings },
    };
  },
});
