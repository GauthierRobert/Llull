/** Reference to a built mesh tile set (RV1 RV-M5); the port that builds it is `geometry/meshTiles`. Lives in the model so a document link can hold it. */

/** A built tile set: `key` = sha256 of the canonical input bytes and build options (64 lowercase hex). Bounds are in the input frame. */
export interface MeshTileSetRef {
  readonly key: string;
  readonly tiles: number;
  readonly levels: number;
  /** Triangles of the full-resolution leaves together (= the input triangle count). */
  readonly triangles: number;
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  /** Geometric error of the root tile (document units): the largest deviation of the coarsest level from the input. */
  readonly rootError: number;
  /** True when the tiles carry the per-vertex member id channel (a member = the position of an entity in the link's main component `order`). */
  readonly memberChannel?: true;
}
