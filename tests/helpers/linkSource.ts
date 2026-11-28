/** Fixtures of the document-link tests: serialized source documents and a fake mesh tile port. USE IN TESTS ONLY. */

import { defaultContext } from '@core/commands/context';
import { execute } from '@core/commands/registry';
import { serializeDocument } from '@core/commands/persistence/serialization';
import type { MeshTileBuildInput, MeshTileOutcome, MeshTilePort } from '@core/geometry/meshTiles';
import type { ExecutionContext } from '@core/commands/types';
import { type CadDocument, createEmptyDocument } from '@core/model/types';
import { newEntity } from '@core/commands/entity/newEntity';
import { memoryMeshAssets, type MemoryMeshAssets } from './memoryMeshAssets';

/** A document of `boxes` boxes (size 1, x = 2 * index) in `units`, plus a polyline (2D, never linked) and a light. */
export function sourceDocument(boxes: number, units: CadDocument['units'] = 'm'): CadDocument {
  let doc: CadDocument = { ...createEmptyDocument(), units };
  for (let index = 0; index < boxes; index += 1) doc = execute(doc, 'add_box', { size: [1, 1, 1], position: [index * 2, 0, 0] }).document;
  return execute(doc, 'draw_polyline', {
    points: [
      [0, 0],
      [1, 0],
      [1, 1],
    ],
  }).document;
}

export const sourceText = (doc: CadDocument): string => serializeDocument(doc);

export interface TileCall {
  readonly input: MeshTileBuildInput;
}

/** A tile port that records its calls and answers `outcome` (default: a 3-tile set). */
export function fakeTilePort(outcome?: MeshTileOutcome): MeshTilePort & { readonly calls: TileCall[] } {
  const calls: TileCall[] = [];
  return {
    calls,
    build(input) {
      calls.push({ input });
      return (
        outcome ?? {
          ok: true,
          tileSet: {
            key: 'a'.repeat(64),
            tiles: 3,
            levels: 2,
            triangles: input.indices.length / 3,
            bounds: { min: [0, 0, 0], max: [1, 1, 1] },
            rootError: 0.5,
          },
        }
      );
    },
  };
}

export function linkContext(extra: Partial<ExecutionContext> = {}): ExecutionContext & { assets: MemoryMeshAssets } {
  const assets = memoryMeshAssets();
  return { ...defaultContext(), meshAssets: assets, ...extra, assets };
}

/**
 * Source document text with one asset-backed mesh of `triangles` full-resolution triangles held by `assets` (its display level is one triangle), plus
 * `unreadable` asset-backed meshes whose assets the store does not hold (their asset claims `claimed` triangles).
 */
export function assetSourceText(assets: MemoryMeshAssets, triangles: number, unreadable = 0, claimed = 5): string {
  const positions: number[] = [];
  const indices: number[] = [];
  for (let index = 0; index < triangles; index += 1) {
    positions.push(index, 0, 0, index + 1, 0, 0, index, 1, 0);
    indices.push(index * 3, index * 3 + 1, index * 3 + 2);
  }
  const display = { positions: [0, 0, 0, 1, 0, 0, 0, 1, 0], indices: [0, 1, 2] };
  const entities: CadDocument['entities'] = {
    big: newEntity('mesh', 'big', { mesh: display, asset: assets.writeMesh({ positions, indices }) }, [0, 0, 0], '#336699'),
  };
  for (let index = 0; index < unreadable; index += 1)
    entities[`lost${index}`] = newEntity(
      'mesh',
      `lost${index}`,
      { mesh: display, asset: { key: 'd'.repeat(64), triangles: claimed, vertices: 3, bounds: { min: [0, 0, 0], max: [1, 1, 0] } } },
      [0, 0, 0],
      '#336699',
    );
  return serializeDocument({ ...createEmptyDocument(), units: 'm', entities, order: Object.keys(entities) });
}
