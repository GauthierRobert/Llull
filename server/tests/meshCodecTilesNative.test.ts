/**
 * RV1 RV-M5 / RV-M6 host side (wire contract RV1 §5d): `ctx.meshCodec` through `llull-compute meshcodec` (a Draco GLB and a meshopt GLB made
 * by the reference encoders: gltf-transform with Google's draco3d and meshoptimizer's own encoder, server/tests/fixtures/gltf), `ctx.meshTiles`
 * through `llull-compute meshtiles` into the tile store, `GET /assets/mesh-tiles/...` (guarded, strict key / file names, 404), and the CLI
 * `file=` mapping of link_document / refresh_link / import_usd. Native runs need an llull-compute with the meshcodec and meshtiles jobs
 * (cargo build --release -p llull-compute in solver/) and are skipped otherwise.
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, beforeEach, describe, expect, it } from 'vitest';
import request from 'supertest';

const TILES = mkdtempSync(path.join(tmpdir(), 'llull-tile-cache-'));
const MESHES = mkdtempSync(path.join(tmpdir(), 'llull-mesh-cache-'));
process.env['LLULL_TILE_CACHE'] = TILES;
process.env['LLULL_MESH_CACHE'] = MESHES;

import type { DracoRequest, MeshoptRequest } from '@core/geometry/meshCodec';
import { getMeshCodecPort, setMeshCodecPort } from '@core/geometry/meshCodec';
import { getMeshTilePort, setMeshTilePort } from '@core/geometry/meshTiles';
import { app } from '../src/index';
import { withFileContent } from '../src/cli/exchange';
import { nativeBinaryPath } from '../src/native/nativeBinary';
import { createMeshCodecPort, installMeshCodecPort, meshCodecJobFiles, parseDracoOutput } from '../src/native/meshCodecPort';
import {
  createMeshTilePort,
  installMeshTilePort,
  isMeshTileFile,
  isMeshTileKey,
  meshTileJobFiles,
  parseTileSetResult,
  tileCacheDir,
} from '../src/native/meshTilePort';
import { requireTool } from '../../tests/requireTool';

const BINARY = nativeBinaryPath('llull-compute');
const usage = BINARY === null ? null : spawnSync(BINARY, [], { encoding: 'utf8' });
const HAS_JOBS = usage !== null && `${usage.stdout}${usage.stderr}`.includes('meshtiles');
if (!HAS_JOBS)
  console.warn(
    'meshCodecTilesNative: llull-compute with the meshcodec / meshtiles jobs not built (cargo build --release in solver/): native runs skipped',
  );
const native = it.skipIf(requireTool('native:llull-compute', HAS_JOBS));

const TOKEN = 'secret-token';
const auth: [string, string] = ['Authorization', `Bearer ${TOKEN}`];
const scratch = mkdtempSync(path.join(tmpdir(), 'llull-meshcodec-test-'));
beforeEach(() => {
  process.env['LLULL_AUTH_TOKEN'] = TOKEN;
});
afterEach(() => {
  delete process.env['LLULL_AUTH_TOKEN'];
});
afterAll(() => {
  for (const dir of [TILES, MESHES, scratch]) rmSync(dir, { recursive: true, force: true });
});

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');
const binary = (response: request.Response, callback: (error: Error | null, body: Buffer) => void): void => {
  const chunks: Buffer[] = [];
  response.on('data', (chunk: Buffer) => chunks.push(chunk));
  response.on('end', () => callback(null, Buffer.concat(chunks)));
};

interface Glb {
  readonly json: {
    readonly bufferViews: readonly { byteOffset?: number; byteLength: number; extensions?: Record<string, Record<string, unknown>> }[];
    readonly meshes: readonly {
      primitives: readonly { extensions?: Record<string, { bufferView: number; attributes: Record<string, number> }> }[];
    }[];
    readonly nodes: readonly { translation?: number[]; scale?: number[] }[];
  };
  readonly bin: Buffer;
}

/** The JSON and BIN chunks of a GLB (the test's own minimal reader: the importer is the core lane's import_gltf). */
function readGlb(file: string): Glb {
  const bytes = readFileSync(path.join(__dirname, 'fixtures', 'gltf', file));
  const jsonLength = bytes.readUInt32LE(12);
  const json = JSON.parse(bytes.subarray(20, 20 + jsonLength).toString('utf8')) as Glb['json'];
  const binStart = 20 + jsonLength;
  return { json, bin: bytes.subarray(binStart + 8, binStart + 8 + bytes.readUInt32LE(binStart)) };
}

/** The fixture grid: 24 x 24 vertices at (0.5 x, 0.5 y, sin(0.4 x) cos(0.3 y)). Max distance of `points` to its nearest grid vertex. */
function gridDeviation(points: readonly (readonly [number, number, number])[]): number {
  let worst = 0;
  for (const [x, y, z] of points) {
    const [i, j] = [Math.round(x / 0.5), Math.round(y / 0.5)];
    worst = Math.max(worst, Math.hypot(x - i * 0.5, y - j * 0.5, z - Math.sin(i * 0.4) * Math.cos(j * 0.3)));
  }
  return worst;
}

describe('mesh codec job files and output parsing', () => {
  it('writes job.json in the contract layout with one input file per request', () => {
    const files = meshCodecJobFiles({
      meshopt: [{ data: new Uint8Array([1, 2]), count: 3, byteStride: 4, mode: 'ATTRIBUTES', filter: 'OCTAHEDRAL' }],
      draco: [{ data: new Uint8Array([3]), attributes: { POSITION: 0 } }],
    });
    expect(Object.keys(files).sort()).toEqual(['draco-in-0', 'job.json', 'meshopt-in-0']);
    expect(JSON.parse(files['job.json'] as string)).toEqual({
      version: 1,
      meshopt: [{ file: 'meshopt-in-0', count: 3, byteStride: 4, mode: 'ATTRIBUTES', filter: 'OCTAHEDRAL' }],
      draco: [{ file: 'draco-in-0', attributes: { POSITION: 0 } }],
    });
  });

  it('parses draco-<i>.bin strictly', () => {
    const name = Buffer.from('POSITION');
    const parts = [[3, 1, 0, 1, 2], [name.length]].map((words) => Buffer.from(new Uint32Array(words).buffer));
    const tail = Buffer.from(new Uint32Array([3, 3]).buffer);
    const values = Buffer.from(new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]).buffer);
    const bytes = Buffer.concat([parts[0] as Buffer, parts[1] as Buffer, name, tail, values]);
    const mesh = parseDracoOutput(bytes);
    expect([...mesh.indices]).toEqual([0, 1, 2]);
    expect(mesh.attributes['POSITION']?.components).toBe(3);
    expect([...(mesh.attributes['POSITION']?.values ?? [])]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0]);
    expect(() => parseDracoOutput(bytes.subarray(0, bytes.length - 1))).toThrow(/truncated/);
    expect(() => parseDracoOutput(Buffer.concat([bytes, Buffer.from([0])]))).toThrow(/trailing/);
  });

  it('refuses an over-limit request before running and installs nothing without the binary', () => {
    const port = createMeshCodecPort(path.join(scratch, 'no-such-binary'));
    const big = port.decode({
      meshopt: [{ data: new Uint8Array(1), count: 1 << 24, byteStride: 8, mode: 'ATTRIBUTES', filter: 'NONE' }],
      draco: [],
    });
    expect(big).toMatchObject({ ok: false, code: 'MESH_CODEC_LIMIT', index: 0 });
    expect(port.decode({ meshopt: [], draco: [] })).toEqual({ ok: true, meshopt: [], draco: [] });
    const broken = port.decode({ meshopt: [], draco: [{ data: new Uint8Array(4), attributes: {} }] });
    expect(broken.ok).toBe(false);
    if (!broken.ok) expect(broken.code).toMatch(/^NATIVE_/);
    const [codec, tiles] = [getMeshCodecPort(), getMeshTilePort()];
    try {
      const env = { LLULL_COMPUTE: path.join(scratch, 'no-such-llull-compute') };
      expect([installMeshCodecPort(env), installMeshTilePort(env)]).toEqual([false, false]);
      expect([getMeshCodecPort(), getMeshTilePort()]).toEqual([null, null]);
    } finally {
      setMeshCodecPort(codec);
      setMeshTilePort(tiles);
    }
  });
});

describe('mesh tile job files, result parsing and the store directory', () => {
  it('writes the four job files with the default budget and parses result.json strictly', () => {
    const files = meshTileJobFiles(
      { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), colors: new Uint32Array([0xff0000]) },
      '/store',
    );
    expect(JSON.parse(files['job.json'] as string)).toEqual({ version: 1, maxTrianglesPerTile: 65536, store: '/store' });
    expect([
      (files['positions.f32'] as Buffer).length,
      (files['indices.u32'] as Buffer).length,
      (files['colors.u32'] as Buffer).length,
    ]).toEqual([36, 12, 4]);
    const good = {
      key: 'a'.repeat(64),
      tiles: 3,
      levels: 2,
      triangles: 10,
      bounds: { min: [0, 0, 0], max: [1, 1, 1] },
      rootError: 0.5,
      cached: false,
    };
    const { cached: _cached, ...reference } = good;
    expect(parseTileSetResult(JSON.stringify(good))).toEqual(reference);
    expect(parseTileSetResult(JSON.stringify({ ...good, members: true }))).toEqual({ ...reference, memberChannel: true });
    const withMembers = meshTileJobFiles(
      { positions: new Float32Array(9), indices: new Uint32Array([0, 1, 2]), colors: new Uint32Array([1]), members: new Uint32Array([5]) },
      '/store',
    );
    expect([...(withMembers['members.u32'] as Buffer)]).toEqual([5, 0, 0, 0]);
    expect(files['members.u32']).toBeUndefined();
    expect(() => parseTileSetResult(JSON.stringify({ ...good, key: 'A'.repeat(64) }))).toThrow(/key/);
    expect(() => parseTileSetResult(JSON.stringify({ ...good, tiles: -1 }))).toThrow(/tiles/);
    expect(() => parseTileSetResult(JSON.stringify({ ...good, bounds: { min: [0, 0], max: [1, 1, 1] } }))).toThrow(/bounds/);
    expect(() => parseTileSetResult(JSON.stringify({ ...good, rootError: null }))).toThrow(/rootError/);
  });

  it('honours LLULL_TILE_CACHE, defaults to ~/.llull/cache/tiles and matches only plain keys and tile file names', () => {
    expect(tileCacheDir({ LLULL_TILE_CACHE: '/tmp/x-tiles' })).toBe(path.resolve('/tmp/x-tiles'));
    expect(tileCacheDir({})).toMatch(/\.llull[\\/]cache[\\/]tiles$/);
    expect(isMeshTileKey('0'.repeat(64))).toBe(true);
    for (const bad of ['0'.repeat(63), 'g'.repeat(64), `${'0'.repeat(64)}/..`]) expect(isMeshTileKey(bad)).toBe(false);
    for (const good of ['manifest.json', '0.bin', '17.bin']) expect(isMeshTileFile(good)).toBe(true);
    for (const bad of ['01.bin', '../0.bin', '0.bin.tmp', 'manifest.json/', '.bin', '1e3.bin', 'x.bin', '0.BIN'])
      expect(isMeshTileFile(bad)).toBe(false);
  });
});

describe('GET /assets/mesh-tiles/:key/:file', () => {
  it('answers 400 for a malformed key or file, 404 for an unknown set and refuses a request without the token', async () => {
    const key = 'b'.repeat(64);
    for (const url of [
      `/assets/mesh-tiles/not-a-key/manifest.json`,
      `/assets/mesh-tiles/${key}/passwd`,
      `/assets/mesh-tiles/${key}/..%2F..%2Fetc%2Fpasswd`,
    ]) {
      const res = await request(app)
        .get(url)
        .set(...auth);
      expect(res.status, url).toBeGreaterThanOrEqual(400);
      expect(res.status, url).toBeLessThan(500);
    }
    const bad = await request(app)
      .get(`/assets/mesh-tiles/${key}/0.json`)
      .set(...auth);
    expect(bad.status).toBe(400);
    const missing = await request(app)
      .get(`/assets/mesh-tiles/${key}/manifest.json`)
      .set(...auth);
    expect(missing.status).toBe(404);
    const anonymous = await request(app).get(`/assets/mesh-tiles/${key}/manifest.json`);
    expect([401, 403]).toContain(anonymous.status);
  });
});

describe('CLI file= of link_document, refresh_link and import_usd', () => {
  it('stores a .llull file in the mesh asset store as fileKey (path= too, kept as provenance) and reads a USD file as base64', () => {
    const file = path.join(scratch, 'plant.llull');
    const text = JSON.stringify({ format: 'llull-document', entities: {} });
    writeFileSync(file, text);
    const key = sha(Buffer.from(text));
    expect(withFileContent('link_document', { name: 'plant', file })).toEqual({ name: 'plant', fileKey: key });
    expect(withFileContent('link_document', { name: 'plant', path: file })).toEqual({ name: 'plant', path: file, fileKey: key });
    expect(withFileContent('refresh_link', { linkId: 'link-1', path: file })).toEqual({ linkId: 'link-1', path: file, fileKey: key });
    expect(readFileSync(path.join(MESHES, 'files', key), 'utf8')).toBe(text);
    const usd = path.join(scratch, 'scene.usda');
    writeFileSync(usd, '#usda 1.0\n');
    expect(withFileContent('import_usd', { file: usd })).toEqual({ dataBase64: Buffer.from('#usda 1.0\n').toString('base64') });
  });
});

describe('native decode of reference-encoded GLBs', () => {
  native('decodes a Draco GLB (gltf-transform + draco3d) to the grid it was made from', () => {
    const { json, bin } = readGlb('grid-draco.glb');
    const extension = json.meshes[0]?.primitives[0]?.extensions?.['KHR_draco_mesh_compression'];
    const view = json.bufferViews[extension?.bufferView ?? -1];
    if (extension === undefined || view === undefined) throw new Error('fixture has no Draco primitive');
    const data = bin.subarray(view.byteOffset ?? 0, (view.byteOffset ?? 0) + view.byteLength);
    const draco: DracoRequest = { data, attributes: extension.attributes };
    const outcome = createMeshCodecPort(BINARY ?? '').decode({ meshopt: [], draco: [draco] });
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const mesh = outcome.draco[0];
    expect(mesh?.indices.length).toBe(23 * 23 * 6);
    const position = mesh?.attributes['POSITION'];
    expect(position?.components).toBe(3);
    const values = position?.values ?? new Float32Array();
    const points: [number, number, number][] = [];
    for (let k = 0; k < values.length; k += 3) points.push([values[k] ?? 0, values[k + 1] ?? 0, values[k + 2] ?? 0]);
    expect(points.length).toBe(576);
    expect(gridDeviation(points)).toBeLessThan(2e-3);
    expect(mesh?.attributes['NORMAL']?.components).toBe(3);
    expect(Math.max(...(mesh?.indices ?? [0]))).toBeLessThan(576);
  });

  native('decodes a meshopt GLB (gltf-transform + meshoptimizer, KHR_mesh_quantization) to the grid it was made from', () => {
    const { json, bin } = readGlb('grid-meshopt.glb');
    const requests: MeshoptRequest[] = json.bufferViews.map((view) => {
      const ext = view.extensions?.['EXT_meshopt_compression'] as
        | {
            byteOffset?: number;
            byteLength: number;
            byteStride: number;
            count: number;
            mode: MeshoptRequest['mode'];
            filter?: MeshoptRequest['filter'];
          }
        | undefined;
      if (ext === undefined) throw new Error('fixture view is not meshopt-compressed');
      const offset = ext.byteOffset ?? 0;
      return {
        data: bin.subarray(offset, offset + ext.byteLength),
        count: ext.count,
        byteStride: ext.byteStride,
        mode: ext.mode,
        filter: ext.filter ?? 'NONE',
      };
    });
    const outcome = createMeshCodecPort(BINARY ?? '').decode({ meshopt: requests, draco: [] });
    if (!outcome.ok) throw new Error(`${outcome.code}: ${outcome.message}`);
    const [indexBytes, positionBytes] = outcome.meshopt;
    const indices = new Uint16Array(indexBytes?.slice().buffer ?? new ArrayBuffer(0));
    expect(indices.length).toBe(3174);
    expect(Math.max(...indices)).toBeLessThan(576);
    const quantized = new Int16Array(positionBytes?.slice().buffer ?? new ArrayBuffer(0));
    const { translation = [0, 0, 0], scale = [1, 1, 1] } = json.nodes[0] ?? {};
    const points: [number, number, number][] = [];
    for (let v = 0; v < 576; v++) {
      const axis = (k: number): number => Math.max((quantized[v * 4 + k] ?? 0) / 32767, -1) * (scale[k] ?? 1) + (translation[k] ?? 0);
      points.push([axis(0), axis(1), axis(2)]);
    }
    expect(gridDeviation(points)).toBeLessThan(2e-3);
  });

  native('names the failing request of a garbled stream (MESH_CODEC_CORRUPT, index)', () => {
    const { json, bin } = readGlb('grid-draco.glb');
    const view = json.bufferViews[0];
    const data = Buffer.from(bin.subarray(view?.byteOffset ?? 0, (view?.byteOffset ?? 0) + (view?.byteLength ?? 0)));
    data.fill(0x5a, 8, 64);
    const good: MeshoptRequest = { data: new Uint8Array(0), count: 0, byteStride: 4, mode: 'ATTRIBUTES', filter: 'NONE' };
    const outcome = createMeshCodecPort(BINARY ?? '').decode({ meshopt: [good], draco: [{ data, attributes: { POSITION: 0 } }] });
    expect(outcome).toMatchObject({ ok: false, code: 'MESH_CODEC_CORRUPT', index: 0 });
  });
});

describe('native tile build and serving', () => {
  native('builds a tile set into LLULL_TILE_CACHE, serves its manifest and tiles, and a rebuild is the same key', async () => {
    const side = 160;
    const positions = new Float32Array(side * side * 3);
    for (let y = 0; y < side; y++)
      for (let x = 0; x < side; x++) positions.set([x * 0.1, y * 0.1, Math.sin(x * 0.13) * Math.cos(y * 0.07)], (y * side + x) * 3);
    const indices: number[] = [];
    for (let y = 0; y < side - 1; y++)
      for (let x = 0; x < side - 1; x++) {
        const a = y * side + x;
        indices.push(a, a + 1, a + side, a + 1, a + side + 1, a + side);
      }
    const colors = new Uint32Array(indices.length / 3).fill(0x3070c0);
    const port = createMeshTilePort(BINARY ?? '', tileCacheDir());
    const input = { positions, indices: new Uint32Array(indices), colors, maxTrianglesPerTile: 4096 };
    const built = port.build(input);
    if (!built.ok) throw new Error(`${built.code}: ${built.message}`);
    const { tileSet } = built;
    expect(tileSet.triangles).toBe(159 * 159 * 2);
    expect(tileSet.levels).toBeGreaterThanOrEqual(2);
    expect(tileSet.rootError).toBeGreaterThan(0);
    expect(tileSet.bounds.max[0]).toBeCloseTo(15.9, 5);

    const manifestRes = await request(app)
      .get(`/assets/mesh-tiles/${tileSet.key}/manifest.json`)
      .set(...auth);
    expect(manifestRes.status).toBe(200);
    expect(manifestRes.headers['content-type']).toContain('application/json');
    expect(manifestRes.headers['cache-control']).toContain('immutable');
    const manifest = manifestRes.body as { key: string; tiles: { id: number; file: string; triangles: number; children: number[] }[] };
    expect(manifest.key).toBe(tileSet.key);
    expect(manifest.tiles.length).toBe(tileSet.tiles);
    const leaf = manifest.tiles.find((tile) => tile.children.length === 0);
    const tileRes = await request(app)
      .get(`/assets/mesh-tiles/${tileSet.key}/${leaf?.file ?? ''}`)
      .set(...auth)
      .buffer(true)
      .parse(binary);
    expect(tileRes.status).toBe(200);
    const bytes = tileRes.body as Buffer;
    expect(bytes.subarray(0, 4).toString('latin1')).toBe('LLMT');
    expect([bytes.readUInt32LE(4), bytes.readUInt32LE(12)]).toEqual([1, leaf?.triangles]);
    const missingTile = await request(app)
      .get(`/assets/mesh-tiles/${tileSet.key}/${manifest.tiles.length + 5}.bin`)
      .set(...auth);
    expect(missingTile.status).toBe(404);

    const again = port.build(input);
    expect(again).toEqual(built);
    const refused = port.build({ ...input, colors: new Uint32Array(1) });
    expect(refused).toMatchObject({ ok: false, code: 'MESH_TILES_INPUT' });

    // the member channel, end to end: job file -> native tiles -> the route
    const members = new Uint32Array(indices.length / 3);
    for (let y = 0; y < side - 1; y++)
      for (let x = 0; x < side - 1; x++) members.fill((x >> 3) % 7, (y * (side - 1) + x) * 2, (y * (side - 1) + x) * 2 + 2);
    const tagged = port.build({ ...input, members });
    if (!tagged.ok) throw new Error(`${tagged.code}: ${tagged.message}`);
    expect(tagged.tileSet.memberChannel).toBe(true);
    expect(built.tileSet.memberChannel).toBeUndefined();
    expect(tagged.tileSet.key).not.toBe(tileSet.key);
    const taggedManifest = (
      await request(app)
        .get(`/assets/mesh-tiles/${tagged.tileSet.key}/manifest.json`)
        .set(...auth)
    ).body as { tiles: { file: string; children: number[] }[] };
    const taggedLeaf = taggedManifest.tiles.find((tile) => tile.children.length === 0);
    const taggedRes = await request(app)
      .get(`/assets/mesh-tiles/${tagged.tileSet.key}/${taggedLeaf?.file ?? ''}`)
      .set(...auth)
      .buffer(true)
      .parse(binary);
    const tile = taggedRes.body as Buffer;
    const [version, vertices, triangles] = [tile.readUInt32LE(4), tile.readUInt32LE(8), tile.readUInt32LE(12)];
    expect(version).toBe(2);
    expect(tile.length).toBe(16 + vertices * 12 + triangles * 12 + vertices * 7);
    const memberAt = (vertex: number): number => tile.readUInt32LE(16 + vertices * 12 + triangles * 12 + vertices * 3 + vertex * 4);
    for (let t = 0; t < triangles; t++) {
      const corner = (k: number): number => tile.readUInt32LE(16 + vertices * 12 + (t * 3 + k) * 4);
      expect(memberAt(corner(1))).toBe(memberAt(corner(0)));
      expect(memberAt(corner(2))).toBe(memberAt(corner(0)));
    }
    for (let v = 0; v < vertices; v++) expect(memberAt(v)).toBeLessThan(7);
  });
});
