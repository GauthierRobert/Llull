/** link_document — place another .llull document in this one as a read-only linked component (RV1 RV-M5). */

import { type Vec3, DEFAULT_LAYER_ID } from '../../model/types';
import { MM_PER_UNIT } from '../../model/units';
import type { DocumentLink } from '../../model/documentLink';
import type { CommandResult } from '../types';
import { defineCommand, vec3, z } from '../schema';
import { changed } from '../noop';
import { currentContext } from '../context';
import { nextId } from '../../lib/id';
import { ORIGIN } from '../../lib/vec3';
import { withEntity } from '../entity/entityOps';
import { instanceEntity } from '../assembly/assemblies';
import { UNIT_SCALE } from '../../geometry/instanceExpansion';
import { refuseLink } from './refusal';
import { isLinkSource, openLinkSource } from './source';
import { linkLimitProblem, snapshotDocument, snapshotTriangleCount, tileSnapshot } from './snapshot';
import { appearanceOverride, isAppearance, withLink } from './overrides';

const COMMAND = 'link_document';

/**
 * @affects [instanceId] — the instance that places the linked document; also adds links[linkId], components[mainId and nested ones] (all with linkId)
 * @invariant the snapshot keeps the source's 3D entities (solids, meshes, instances, NURBS sheets; 2D shapes, curves, lights, cameras stay behind), on the default layer, colour kept, material and appearance references dropped
 * @invariant source units differing from the host's become a uniform scale on the instance (geometry stays in source units, tiles too)
 * @invariant a source with its own links is flattened: its linked components are copied as ordinary components of this link (no link chains); its instance arrays are not imported
 * @invariant kernel-optional: a recipe-storage (v4) source needs ctx.kernel to be read; a snapshot above LINK_TILE_THRESHOLD triangles is tiled through ctx.meshTiles, else linked untiled with a warning
 * @failure neither / both of fileKey and text -> LINK_PARAM_INVALID; no asset store or no such key -> LINK_SOURCE_UNAVAILABLE; unparsable, invalid or entity-less source -> LINK_SOURCE_INVALID; over 1000000 triangles or 100000 expanded leaf entities -> LINK_LIMIT
 */
export const linkDocument = defineCommand({
  name: COMMAND,
  annotations: { kernelOptional: true },
  description:
    'Place another .llull document in this one as a read-only linked component (external reference), with its own placement, visibility and appearance. ' +
    'Give exactly one of fileKey (sha256 of the file in the mesh asset store; the CLI `file=PATH` imports it and fills it) or text (the .llull JSON). ' +
    "The source's 3D entities (solids, meshes, instances, sheets) are snapshotted into a component that cannot be edited afterwards (LINK_READ_ONLY): " +
    'refresh_link re-reads the file, embed_link makes the snapshot editable, unlink_document removes it, set_link_override changes visibility / appearance, and the returned instance can be moved or rotated. ' +
    "A source in other units is scaled to this document's units on the instance. A link above 200000 triangles is tiled for streaming when the host has a tile builder (else a LINK_UNTILED warning). " +
    'Returns the instance id in affected and data { linkId, componentId, instanceId, entities, triangles, tiled, warnings }. Refusals: LINK_PARAM_INVALID, LINK_SOURCE_UNAVAILABLE, LINK_SOURCE_INVALID, LINK_LIMIT (more than 1000000 triangles). Triangles are counted from the real content (the asset store), never from a count the file claims.',
  params: z.object({
    name: z.string().min(1).describe('Name of the link (shown by list_links and used as the instance name), e.g. "Plant 3 structure".'),
    fileKey: z
      .string()
      .optional()
      .describe(
        'sha256 (64 lowercase hex) of a .llull file held by the mesh asset store; the CLI `file=PATH` stores the file and fills it. Give exactly one of fileKey or text.',
      ),
    text: z.string().optional().describe('The .llull document JSON (a save file). Give exactly one of fileKey or text.'),
    path: z
      .string()
      .optional()
      .describe(
        'Where the file lives, kept as provenance only (the content is identified by its hash). Default: empty. CLI: `path=PATH` without file= / fileKey / text also imports that file and fills fileKey; give fileKey or text as well to record the path only.',
      ),
    position: vec3("World position [x, y, z] of the linked document origin, in this document's units. Default [0, 0, 0].").optional(),
    rotation: vec3('Euler rotation [rx, ry, rz] in radians (XYZ order). Default [0, 0, 0].').optional(),
    scale: vec3('Extra per-axis scale of the instance on top of the unit conversion. Default [1, 1, 1].').optional(),
    visible: z.boolean().optional().describe('false links the document hidden. Default true.'),
    appearance: z
      .string()
      .optional()
      .describe(
        'Library appearance id (see list_appearances, e.g. "painted", "steel") drawn over every member of the link. Default: the linked colours.',
      ),
    color: z.string().optional().describe('Hex "#rrggbb" tint for `appearance` (meant for "painted"). Needs appearance.'),
  }),
  run: (doc, params, ctx): CommandResult => {
    if (params.color !== undefined && params.appearance === undefined)
      return refuseLink(doc, COMMAND, 'LINK_PARAM_INVALID', 'color needs appearance', { path: 'color' });
    const source = openLinkSource(doc, COMMAND, params, ctx);
    if (!isLinkSource(source)) return source;
    let appearance;
    if (params.appearance !== undefined) {
      appearance = appearanceOverride(doc, COMMAND, params.appearance, params.color);
      if (!isAppearance(appearance)) return appearance;
    }
    const linkId = nextId('link');
    const mainId = nextId('comp');
    const instanceId = nextId('instance');
    const snapshot = snapshotDocument(source.document, linkId, mainId, params.name);
    if (typeof snapshot === 'string') return refuseLink(doc, COMMAND, 'LINK_SOURCE_INVALID', snapshot, { path: 'fileKey' });
    if (snapshot.entities === 0)
      return refuseLink(doc, COMMAND, 'LINK_SOURCE_INVALID', 'the document holds no 3D entity (solid, mesh, instance or sheet) to link', {
        path: 'fileKey',
      });
    const context = ctx ?? currentContext();
    const triangles = snapshotTriangleCount(snapshot.components, mainId, context.meshAssets);
    const overLimit = linkLimitProblem(triangles);
    if (overLimit !== null) return refuseLink(doc, COMMAND, 'LINK_LIMIT', overLimit, { path: 'fileKey' });
    const tiled = tileSnapshot(snapshot.components, mainId, triangles, context.meshTiles, context.meshAssets);
    const unitScale = MM_PER_UNIT[source.document.units] / MM_PER_UNIT[doc.units];
    const base = params.scale ?? UNIT_SCALE;
    const scale: Vec3 = [base[0] * unitScale, base[1] * unitScale, base[2] * unitScale];
    const position = params.position ?? ORIGIN;
    const link: DocumentLink = {
      id: linkId,
      name: params.name,
      source: { path: params.path ?? '', key: source.key, units: source.document.units, entities: snapshot.entities, triangles },
      componentId: mainId,
      instanceId,
      overrides: { visible: params.visible ?? true, ...(appearance === undefined ? {} : { appearance }) },
      ...(tiled.tiles === undefined ? {} : { tiles: tiled.tiles }),
    };
    const instance = {
      ...instanceEntity(instanceId, mainId, position, params.rotation ?? ORIGIN, scale),
      name: params.name,
      layerId: DEFAULT_LAYER_ID,
    };
    const next = withLink(withEntity({ ...doc, components: { ...doc.components, ...snapshot.components } }, instance), link);
    const componentCount = Object.keys(snapshot.components).length;
    const notes = [
      ...(source.document.units === doc.units ? [] : [`scaled x${unitScale} (${source.document.units} -> ${doc.units})`]),
      ...(snapshot.skippedInstanceArrays > 0 ? [`${snapshot.skippedInstanceArrays} instance array(s) not imported`] : []),
      ...tiled.warnings.map((warning) => `${warning.code}: ${warning.message}`),
    ];
    return {
      ...changed(
        next,
        `link_document: linked '${params.name}' (${linkId}): ${snapshot.entities} entities, ${triangles} triangles, ${componentCount} component(s) (main ${mainId}), instance ${instanceId}` +
          `${tiled.tiles === undefined ? '' : `, tiled into ${tiled.tiles.tiles} tiles (${tiled.tiles.levels} levels)`}.${notes.length === 0 ? '' : ` ${notes.join('; ')}.`}`,
        [instanceId],
      ),
      data: {
        linkId,
        componentId: mainId,
        instanceId,
        entities: snapshot.entities,
        triangles,
        tiled: tiled.tiles !== undefined,
        warnings: tiled.warnings,
      },
    };
  },
});
