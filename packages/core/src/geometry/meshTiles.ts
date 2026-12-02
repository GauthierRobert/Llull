/**
 * Mesh tile port (RV1 RV-M5, wire contract RV1 §5d): builds a streamed level-of-detail tile tree of a large triangle set in native code
 * (`llull-compute meshtiles`, octree split + per-level decimation, the store design of `llull-cloud`). The tiles live in the host's
 * content-addressed tile store, outside the document; the document holds a `MeshTileSetRef`. Like the mesh / image asset ports, `build` is an
 * idempotent cache write: the same input gives the same key, so a replay recomputes the same reference and the command stays pure.
 */

import type { MeshTileSetRef } from '../model/meshTileSet';

/** Triangles to tile, in one frame: positions xyz per vertex, three indices per triangle, one 0xRRGGBB sRGB colour per triangle. */
export interface MeshTileBuildInput {
  readonly positions: Float32Array;
  readonly indices: Uint32Array;
  readonly colors: Uint32Array;
  /** One member id per triangle (RV1 §5f): the tiles then carry a per-vertex member channel the viewport hides members by. Optional. */
  readonly members?: Uint32Array;
  /** Leaf (and per-tile) triangle budget; default 65536. */
  readonly maxTrianglesPerTile?: number;
}

export type MeshTileOutcome =
  | { readonly ok: true; readonly tileSet: MeshTileSetRef }
  | { readonly ok: false; readonly code: string; readonly message: string };

export interface MeshTilePort {
  build(input: MeshTileBuildInput): MeshTileOutcome;
}

let installed: MeshTilePort | null = null;

/** Install (or with null, remove) the process mesh tile builder (`ctx.meshTiles` of the default context). Composition roots / hosts only. */
export function setMeshTilePort(port: MeshTilePort | null): void {
  installed = port;
}

/** The installed native tile builder, or null (a large linked document then links untiled, with a warning). */
export function getMeshTilePort(): MeshTilePort | null {
  return installed;
}
