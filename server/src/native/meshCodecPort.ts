/**
 * `ctx.meshCodec` host transport (RV1 RV-M6, wire contract RV1 §5d): a `MeshCodecPort` that writes one job folder per glTF file (job.json and
 * one input file per compressed buffer view / primitive), runs `llull-compute meshcodec <folder>` and reads `meshopt-<i>.bin` / `draco-<i>.bin`
 * back (hash-checked). One process per imported file. Installed by the CLI and the backend only when the binary exists.
 * Environment: LLULL_COMPUTE / LLULL_NATIVE_DIR (binary), LLULL_NATIVE_KEEP=1 (keep job folders).
 */

import type { DracoMesh, MeshCodecOutcome, MeshCodecPort, MeshCodecRequest } from '@core/geometry/meshCodec';
import { setMeshCodecPort } from '@core/geometry/meshCodec';
import { errorMessage } from '@lib/errorMessage';
import { readOutputSync, runComputeSync, withJobFolderSync } from './computeJob';
import { nativeBinaryPath } from './nativeBinary';

/** Named guards (RV1 §5d): the native limits, checked here too so an oversized request never reaches the disk. */
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const PROCESS_TIMEOUT_MS = 120_000;
const MAX_EVENT_BYTES = 1024 * 1024;

type Failure = Extract<MeshCodecOutcome, { ok: false }>;
const failure = (code: string, message: string, index?: number): Failure => ({
  ok: false,
  code,
  message,
  ...(index !== undefined ? { index } : {}),
});

const bytesOf = (view: Uint8Array): Buffer => Buffer.from(view.buffer, view.byteOffset, view.byteLength);

/** The files of one job folder: job.json plus `meshopt-in-<i>` / `draco-in-<i>` inputs. */
export function meshCodecJobFiles(request: MeshCodecRequest): Record<string, Buffer | string> {
  const files: Record<string, Buffer | string> = {};
  const meshopt = request.meshopt.map((entry, index) => {
    const file = `meshopt-in-${index}`;
    files[file] = bytesOf(entry.data);
    return { file, count: entry.count, byteStride: entry.byteStride, mode: entry.mode, filter: entry.filter };
  });
  const draco = request.draco.map((entry, index) => {
    const file = `draco-in-${index}`;
    files[file] = bytesOf(entry.data);
    return { file, attributes: entry.attributes };
  });
  files['job.json'] = JSON.stringify({ version: 1, meshopt, draco });
  return files;
}

/** A request over the native limits, refused before the job runs; null when every request is within them. */
function overLimit(request: MeshCodecRequest): Failure | null {
  for (const [index, entry] of request.meshopt.entries()) {
    if (entry.data.byteLength > MAX_REQUEST_BYTES || entry.count * entry.byteStride > MAX_REQUEST_BYTES)
      return failure('MESH_CODEC_LIMIT', `meshopt[${index}]: over the ${MAX_REQUEST_BYTES}-byte request limit`, index);
  }
  for (const [index, entry] of request.draco.entries()) {
    if (entry.data.byteLength > MAX_REQUEST_BYTES)
      return failure('MESH_CODEC_LIMIT', `draco[${index}]: over the ${MAX_REQUEST_BYTES}-byte request limit`, index);
  }
  return null;
}

/**
 * `draco-<i>.bin`: `u32 indexCount, u32 attributeCount`, the u32 indices, then per attribute `u32 nameLength, name, u32 components,
 * u32 vertexCount, f32 values` (little-endian). Throws on a malformed file.
 */
export function parseDracoOutput(bytes: Buffer): DracoMesh {
  let at = 0;
  const u32 = (): number => {
    if (at + 4 > bytes.length) throw new Error('draco output is truncated');
    const value = bytes.readUInt32LE(at);
    at += 4;
    return value;
  };
  const take = (length: number): Buffer => {
    if (at + length > bytes.length) throw new Error('draco output is truncated');
    const slice = bytes.subarray(at, at + length);
    at += length;
    return slice;
  };
  const copy = (slice: Buffer): ArrayBuffer => {
    const out = new Uint8Array(slice.length);
    out.set(slice);
    return out.buffer;
  };
  const indexCount = u32();
  const attributeCount = u32();
  const indices = new Uint32Array(copy(take(indexCount * 4)));
  // Null prototype: an attribute named `__proto__` / `constructor` (glTF attribute keys are untrusted) is an ordinary key.
  const attributes = Object.create(null) as Record<string, { components: number; values: Float32Array }>;
  for (let k = 0; k < attributeCount; k++) {
    const name = take(u32()).toString('utf8');
    const components = u32();
    const vertexCount = u32();
    attributes[name] = { components, values: new Float32Array(copy(take(components * vertexCount * 4))) };
  }
  if (at !== bytes.length) throw new Error('draco output has trailing bytes');
  return { indices, attributes };
}

/** `meshopt[2]: ...` / `draco[0]: ...` -> the request index the native error names. */
const failingIndex = (message: string): number | undefined => {
  const match = /^(?:meshopt|draco)\[(\d+)\]/.exec(message);
  return match?.[1] === undefined ? undefined : Number(match[1]);
};

/** A port running `binary meshcodec`. */
export function createMeshCodecPort(binary: string, env: NodeJS.ProcessEnv = process.env): MeshCodecPort {
  return {
    decode(request): MeshCodecOutcome {
      const refused = overLimit(request);
      if (refused !== null) return refused;
      if (request.meshopt.length === 0 && request.draco.length === 0) return { ok: true, meshopt: [], draco: [] };
      try {
        return withJobFolderSync(
          meshCodecJobFiles(request),
          (folder) => {
            const run = runComputeSync(binary, ['meshcodec', folder], folder, PROCESS_TIMEOUT_MS, env, MAX_EVENT_BYTES);
            if (!run.ok) {
              const message = run.message ?? 'llull-compute meshcodec failed';
              return failure(run.code ?? 'NATIVE_PROTOCOL', message, failingIndex(message));
            }
            const meshopt = request.meshopt.map((entry, index) => {
              const bytes = readOutputSync(folder, run, `meshopt-${index}.bin`);
              if (bytes.length !== entry.count * entry.byteStride) throw new Error(`meshopt-${index}.bin is ${bytes.length} bytes`);
              return new Uint8Array(bytes);
            });
            const draco = request.draco.map((_, index) => parseDracoOutput(readOutputSync(folder, run, `draco-${index}.bin`)));
            return { ok: true, meshopt, draco };
          },
          env,
        );
      } catch (error) {
        return failure('NATIVE_PROTOCOL', errorMessage(error));
      }
    },
  };
}

/** Installs the native decoder as the process `ctx.meshCodec` when `llull-compute` exists; returns whether it did. */
export function installMeshCodecPort(env: NodeJS.ProcessEnv = process.env): boolean {
  const binary = nativeBinaryPath('llull-compute', env);
  setMeshCodecPort(binary === null ? null : createMeshCodecPort(binary, env));
  return binary !== null;
}
