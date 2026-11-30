// The ONE decoder of the binary result files the flow transports store: `LLSL` (a slice patch) and `LLST` (streamline polylines) from
// `llull-compute flow-query`, and `LLSG` (the flow surface: triangles in world metres + per-triangle fields, built by `surfaceFile.ts`). Pure: bytes in, typed arrays out; nothing is computed about the flow. Read by the viewport overlay (`src/ui`) and the
// headless `cfd_render` (`server/`); the bytes are untrusted (the backend serves them), so every header word is checked before it sizes anything.

import type { Vec3 } from '@core/model/types';

/** A sampled plane patch: sample `(iu, iv)` sits at `origin + iu spacing axisU + iv spacing axisV` (world metres); NaN = no value. */
export interface SliceFile {
  readonly samples: number;
  readonly origin: Vec3;
  readonly axisU: Vec3;
  readonly axisV: Vec3;
  readonly spacingM: number;
  readonly field: string;
  /** Row-major in v then u, `samples` squared. */
  readonly values: Float32Array;
  /** Range of the finite values; null when the whole patch is empty. */
  readonly range: { readonly min: number; readonly max: number } | null;
}

/** Polyline `k` is points `offsets[k] .. offsets[k + 1]` (world metres, speed in m/s). */
export interface StreamlinesFile {
  readonly lineCount: number;
  readonly pointCount: number;
  readonly offsets: Uint32Array;
  readonly positions: Float32Array;
  readonly speeds: Float32Array;
  readonly range: { readonly min: number; readonly max: number } | null;
}

/** The flow surface with its per-triangle fields: triangle `t` is positions `9 t .. 9 t + 8` (three vertices, world metres); NaN = no value. */
export interface SurfaceFile {
  readonly triangles: number;
  readonly positions: Float32Array;
  readonly fields: readonly {
    readonly name: string;
    readonly values: Float32Array;
    readonly range: { readonly min: number; readonly max: number } | null;
  }[];
}

export const SURFACE_HEADER_BYTES = 16;
export const SURFACE_NAME_BYTES = 16;
/** Named guards: the backend serves files of at most 64 MiB, so a surface holds at most 1 M triangles and 8 fields (the file length is checked against the header). */
export const MAX_SURFACE_TRIANGLES = 1_000_000;
export const MAX_SURFACE_FIELDS = 8;
const SLICE_HEADER_BYTES = 72;
const STREAMLINES_HEADER_BYTES = 16;
/** Named guards: the solver caps a patch at 512 samples a side and a rake at 4096 seeds; the backend serves files of at most 64 MiB (16 bytes a point). */
const MAX_SAMPLES = 512;
const MAX_LINES = 4096;
const MAX_POINTS = 4_000_000;

const magic = (bytes: Uint8Array, text: string): boolean => [...text].every((char, k) => bytes[k] === char.charCodeAt(0));

/** The little-endian f32 / u32 words of `bytes[from, from + count * 4)` in a fresh, aligned array. */
function words<T extends Float32Array | Uint32Array>(
  bytes: Uint8Array,
  from: number,
  count: number,
  kind: new (buffer: ArrayBuffer) => T,
): T {
  // Uint8Array.from copies: a Node Buffer's slice is a view over a shared pool whose `.buffer` is not these bytes.
  return new kind(Uint8Array.from(bytes.subarray(from, from + count * 4)).buffer);
}

function rangeOf(values: Float32Array): { min: number; max: number } | null {
  let min = Infinity;
  let max = -Infinity;
  for (const value of values) {
    if (!Number.isFinite(value)) continue;
    if (value < min) min = value;
    if (value > max) max = value;
  }
  return min <= max ? { min, max } : null;
}

const vec3At = (floats: Float32Array, at: number): Vec3 => [floats[at] ?? 0, floats[at + 1] ?? 0, floats[at + 2] ?? 0];

/** The slice patch of an `LLSL` file, or what is wrong with it. */
export function parseSliceFile(bytes: Uint8Array): SliceFile | string {
  if (bytes.length < SLICE_HEADER_BYTES || !magic(bytes, 'LLSL')) return 'The file is not an LLSL slice.';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [nu, nv] = [view.getUint32(8, true), view.getUint32(12, true)];
  if (view.getUint32(4, true) !== 1 || nu !== nv || nu < 2 || nu > MAX_SAMPLES)
    return `Unsupported slice (version, ${nu} x ${nv} samples).`;
  if (bytes.length !== SLICE_HEADER_BYTES + 4 * nu * nv) return 'The slice file has the wrong length.';
  const header = words(bytes, 16, 10, Float32Array);
  if (!header.every(Number.isFinite) || (header[9] ?? 0) <= 0)
    return 'The slice header holds a non-finite number or a non-positive spacing.';
  const values = words(bytes, SLICE_HEADER_BYTES, nu * nv, Float32Array);
  const name = new TextDecoder().decode(bytes.subarray(56, SLICE_HEADER_BYTES)).replace(/\0+$/, '');
  return {
    samples: nu,
    origin: vec3At(header, 0),
    axisU: vec3At(header, 3),
    axisV: vec3At(header, 6),
    spacingM: header[9] ?? 0,
    field: name,
    values,
    range: rangeOf(values),
  };
}

/** The polylines of an `LLST` file, or what is wrong with it. */
export function parseStreamlinesFile(bytes: Uint8Array): StreamlinesFile | string {
  if (bytes.length < STREAMLINES_HEADER_BYTES || !magic(bytes, 'LLST')) return 'The file is not an LLST streamline file.';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [lineCount, pointCount] = [view.getUint32(8, true), view.getUint32(12, true)];
  if (view.getUint32(4, true) !== 1) return 'Unsupported streamline file version.';
  if (lineCount > MAX_LINES || pointCount > MAX_POINTS)
    return `The streamline file declares ${lineCount} lines and ${pointCount} points: too many.`;
  if (bytes.length !== STREAMLINES_HEADER_BYTES + 4 * (lineCount + 1) + 16 * pointCount) return 'The streamline file has the wrong length.';
  const offsets = words(bytes, STREAMLINES_HEADER_BYTES, lineCount + 1, Uint32Array);
  if (
    offsets[0] !== 0 ||
    offsets[lineCount] !== pointCount ||
    offsets.some((at, k) => at > pointCount || (k > 0 && at < (offsets[k - 1] ?? 0)))
  )
    return 'The streamline offsets are inconsistent.';
  const positionsAt = STREAMLINES_HEADER_BYTES + 4 * (lineCount + 1);
  const positions = words(bytes, positionsAt, 3 * pointCount, Float32Array);
  if (!positions.every(Number.isFinite)) return 'The streamline file holds a non-finite position.';
  const speeds = words(bytes, positionsAt + 12 * pointCount, pointCount, Float32Array);
  return { lineCount, pointCount, offsets, positions, speeds, range: rangeOf(speeds) };
}

/** The surface of an `LLSG` file, or what is wrong with it. */
export function parseSurfaceFile(bytes: Uint8Array): SurfaceFile | string {
  if (bytes.length < SURFACE_HEADER_BYTES || !magic(bytes, 'LLSG')) return 'The file is not an LLSG flow surface.';
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const [triangles, fieldCount] = [view.getUint32(8, true), view.getUint32(12, true)];
  if (view.getUint32(4, true) !== 1) return 'Unsupported flow surface version.';
  if (triangles < 1 || triangles > MAX_SURFACE_TRIANGLES || fieldCount > MAX_SURFACE_FIELDS)
    return `The flow surface declares ${triangles} triangles and ${fieldCount} fields: out of range.`;
  const fieldBytes = SURFACE_NAME_BYTES + 4 * triangles;
  if (bytes.length !== SURFACE_HEADER_BYTES + 36 * triangles + fieldCount * fieldBytes)
    return 'The flow surface file has the wrong length.';
  const positions = words(bytes, SURFACE_HEADER_BYTES, 9 * triangles, Float32Array);
  if (!positions.every(Number.isFinite)) return 'The flow surface holds a non-finite position.';
  const fields = Array.from({ length: fieldCount }, (_, k) => {
    const at = SURFACE_HEADER_BYTES + 36 * triangles + k * fieldBytes;
    const values = words(bytes, at + SURFACE_NAME_BYTES, triangles, Float32Array);
    const name = new TextDecoder().decode(bytes.subarray(at, at + SURFACE_NAME_BYTES)).replace(/\0+$/, '');
    return { name, values, range: rangeOf(values) };
  });
  return { triangles, positions, fields };
}
