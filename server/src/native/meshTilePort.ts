/**
 * `ctx.meshTiles` host transport (RV1 RV-M5, wire contract RV1 §5d): a `MeshTilePort` that writes one job folder (job.json, positions.f32,
 * indices.u32, colors.u32, members.u32 when given), runs `llull-compute meshtiles <folder>` and reads `result.json` back as the `MeshTileSetRef`. The tiles themselves
 * land in this machine's tile store, content-addressed (`<store>/<key>/manifest.json` + `<id>.bin`, written atomically by the job; the same
 * input is a cache hit), served by `GET /assets/mesh-tiles/...` (`meshTileRoutes.ts`). Installed by the CLI and the backend only when the
 * binary exists. Environment: LLULL_TILE_CACHE (store, default ~/.llull/cache/tiles), LLULL_COMPUTE / LLULL_NATIVE_DIR, LLULL_NATIVE_KEEP=1.
 */

import { homedir } from 'node:os';
import path from 'node:path';
import type { MeshTileBuildInput, MeshTileOutcome, MeshTilePort } from '@core/geometry/meshTiles';
import type { MeshTileSetRef } from '@core/model/meshTileSet';
import { setMeshTilePort } from '@core/geometry/meshTiles';
import { errorMessage } from '@lib/errorMessage';
import { isRecord } from '@lib/isRecord';
import { readOutputSync, runComputeSync, withJobFolderSync } from './computeJob';
import { nativeBinaryPath } from './nativeBinary';

/** Default leaf / per-tile triangle budget (RV1 §5d). */
const DEFAULT_TILE_TRIANGLES = 65_536;
/** Named guard: 10^6 triangles build in ~4 s on four cores (release); this leaves room up to the native 10^8-triangle job limit. */
const PROCESS_TIMEOUT_MS = 30 * 60_000;
const MAX_EVENT_BYTES = 4 * 1024 * 1024;

const KEY = /^[0-9a-f]{64}$/;
const TILE_FILE = /^(?:manifest\.json|(?:0|[1-9]\d{0,8})\.bin)$/;

export const isMeshTileKey = (value: string): boolean => KEY.test(value);
/** `manifest.json` or `<id>.bin` (a decimal id without leading zeros): nothing else is ever served from a tile set. */
export const isMeshTileFile = (value: string): boolean => TILE_FILE.test(value);

export function tileCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const configured = env['LLULL_TILE_CACHE'];
  return configured !== undefined && configured !== '' ? path.resolve(configured) : path.join(homedir(), '.llull', 'cache', 'tiles');
}

type Failure = Extract<MeshTileOutcome, { ok: false }>;
const failure = (code: string, message: string): Failure => ({ ok: false, code, message });

const bytesOf = (view: ArrayBufferView): Buffer => Buffer.from(view.buffer, view.byteOffset, view.byteLength);

/** The files of one job folder. */
export function meshTileJobFiles(input: MeshTileBuildInput, store: string): Record<string, Buffer | string> {
  const files: Record<string, Buffer | string> = {
    'job.json': JSON.stringify({ version: 1, maxTrianglesPerTile: input.maxTrianglesPerTile ?? DEFAULT_TILE_TRIANGLES, store }),
    'positions.f32': bytesOf(input.positions),
    'indices.u32': bytesOf(input.indices),
    'colors.u32': bytesOf(input.colors),
  };
  if (input.members !== undefined) files['members.u32'] = bytesOf(input.members);
  return files;
}

const vec3 = (value: unknown): readonly [number, number, number] | null =>
  Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v))
    ? [value[0] as number, value[1] as number, value[2] as number]
    : null;

/** `result.json` checked field by field; throws on a malformed file. */
export function parseTileSetResult(text: string): MeshTileSetRef {
  const value: unknown = JSON.parse(text);
  if (!isRecord(value)) throw new Error('result.json is not an object');
  const count = (key: string): number => {
    const field = value[key];
    if (typeof field !== 'number' || !Number.isInteger(field) || field < 0) throw new Error(`result.json ${key} is not a count`);
    return field;
  };
  const { key, bounds, rootError } = value;
  if (typeof key !== 'string' || !isMeshTileKey(key)) throw new Error('result.json key is not 64 lowercase hex');
  const min = isRecord(bounds) ? vec3(bounds['min']) : null;
  const max = isRecord(bounds) ? vec3(bounds['max']) : null;
  if (min === null || max === null) throw new Error('result.json bounds are not two finite xyz triples');
  if (typeof rootError !== 'number' || !Number.isFinite(rootError) || rootError < 0)
    throw new Error('result.json rootError is not a distance');
  const ref = { key, tiles: count('tiles'), levels: count('levels'), triangles: count('triangles'), bounds: { min, max }, rootError };
  return value['members'] === true ? { ...ref, memberChannel: true } : ref;
}

/** A port running `binary meshtiles` into the tile store `store`. */
export function createMeshTilePort(binary: string, store: string = tileCacheDir(), env: NodeJS.ProcessEnv = process.env): MeshTilePort {
  return {
    build(input): MeshTileOutcome {
      try {
        return withJobFolderSync(
          meshTileJobFiles(input, store),
          (folder) => {
            const run = runComputeSync(binary, ['meshtiles', folder], folder, PROCESS_TIMEOUT_MS, env, MAX_EVENT_BYTES);
            if (!run.ok) return failure(run.code ?? 'NATIVE_PROTOCOL', run.message ?? 'llull-compute meshtiles failed');
            return { ok: true, tileSet: parseTileSetResult(readOutputSync(folder, run, 'result.json').toString('utf8')) };
          },
          env,
        );
      } catch (error) {
        return failure('NATIVE_PROTOCOL', errorMessage(error));
      }
    },
  };
}

/** Installs the native tile builder as the process `ctx.meshTiles` when `llull-compute` exists; returns whether it did. */
export function installMeshTilePort(env: NodeJS.ProcessEnv = process.env): boolean {
  const binary = nativeBinaryPath('llull-compute', env);
  setMeshTilePort(binary === null ? null : createMeshTilePort(binary, tileCacheDir(env), env));
  return binary !== null;
}
