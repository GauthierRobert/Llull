/**
 * External document references (RV1 RV-M5, closes G15 / G17): another `.llull` file placed in this document as a read-only snapshot. The
 * snapshot lives in ordinary `components` (every component of the link carries `Component.linkId`), placement is the link instance entity's own
 * transform (one source of truth), and the link record holds provenance and view overrides. Large links carry a tile set built by `ctx.meshTiles`.
 */

import type { Appearance } from './appearance';
import type { MeshTileSetRef } from './meshTileSet';

/** Triangles of a link's snapshot above which `link_document` builds a streamed tile set (named, provisional: RV1 §5d). */
export const LINK_TILE_THRESHOLD = 200_000;

/**
 * @invariant id is `link-<step>.<k>`; componentId names a component with `linkId === id`, instanceId an instance of it; every component with
 *   `linkId === id` is read-only (guard LINK_READ_ONLY); hiddenEntityIds name entities of the link's main component
 */
export interface DocumentLink {
  readonly id: string;
  readonly name: string;
  readonly source: {
    /** Where the file was when linked (informational; the key identifies the content). Empty when linked from text. */
    readonly path: string;
    /** sha256 (64 lowercase hex) of the linked file's bytes. */
    readonly key: string;
    /** The source document's units (a `DocumentUnit` value). */
    readonly units: 'mm' | 'cm' | 'm' | 'in' | 'ft';
    /** Entities snapshotted into the main component. */
    readonly entities: number;
    /** Triangles of the snapshot at full resolution. */
    readonly triangles: number;
  };
  readonly componentId: string;
  readonly instanceId: string;
  readonly overrides: { readonly visible: boolean; readonly appearance?: Appearance; readonly hiddenEntityIds?: readonly string[] };
  /** Present when the snapshot was tiled: the viewport streams these tiles instead of drawing the members. */
  readonly tiles?: MeshTileSetRef;
}
