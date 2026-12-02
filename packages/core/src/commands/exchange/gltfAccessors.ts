/**
 * Bounds-checked accessor reads for import_gltf: float vectors (FLOAT, and byte / short integers, normalized or not: KHR_mesh_quantization),
 * unsigned scalar indices, strided or packed, sparse substitution, never past a bufferView. A bufferView compressed with
 * EXT_meshopt_compression reads from its decoded bytes (`decodedViews`).
 */

import type { GltfBuffers } from './gltfContainer';
import { GltfError, type Json, indexOf, listAt } from './gltfJson';
import { isRecord } from '../../lib/isRecord';

const COMPONENTS = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 } as const;
type AccessorType = keyof typeof COMPONENTS;

/** componentType -> byte size (BYTE, UNSIGNED_BYTE, SHORT, UNSIGNED_SHORT, UNSIGNED_INT, FLOAT). */
const COMPONENT_BYTES: Readonly<Record<number, number>> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 };
const FLOAT_TYPES: readonly number[] = [5120, 5121, 5122, 5123, 5125, 5126];
const INDEX_TYPES: readonly number[] = [5121, 5123, 5125];

/** Resolved layout of one accessor inside its buffer. */
interface Layout {
  readonly bytes: Uint8Array;
  readonly start: number;
  readonly stride: number;
  readonly count: number;
  readonly componentType: number;
  readonly normalized: boolean;
  readonly sparse: Json | null;
}

/** One component at `at`, as a number (normalized integers mapped to [0, 1] / [-1, 1] as the glTF spec says). */
function readComponent(view: DataView, at: number, componentType: number, normalized: boolean): number {
  switch (componentType) {
    case 5120: {
      const v = view.getInt8(at);
      return normalized ? Math.max(v / 127, -1) : v;
    }
    case 5121: {
      const v = view.getUint8(at);
      return normalized ? v / 255 : v;
    }
    case 5122: {
      const v = view.getInt16(at, true);
      return normalized ? Math.max(v / 32767, -1) : v;
    }
    case 5123: {
      const v = view.getUint16(at, true);
      return normalized ? v / 65535 : v;
    }
    case 5125:
      return view.getUint32(at, true);
    default:
      return view.getFloat32(at, true);
  }
}

/** Reads accessors of one glTF file. */
export class GltfAccessors {
  private readonly accessors: readonly unknown[];
  private readonly views: readonly unknown[];
  /** bufferView index -> decoded bytes (meshopt): the view then starts at 0 with the stride its compression extension declares. */
  readonly decodedViews = new Map<number, { readonly bytes: Uint8Array; readonly stride: number }>();

  constructor(
    json: Json,
    private readonly buffers: GltfBuffers,
  ) {
    this.accessors = listAt(json, 'accessors', 'glTF');
    this.views = listAt(json, 'bufferViews', 'glTF');
  }

  /** Number of accessors (for index validation by callers). */
  get length(): number {
    return this.accessors.length;
  }

  /** Number of bufferViews. */
  get viewCount(): number {
    return this.views.length;
  }

  /** Bytes of bufferView `index` (decoded when compressed). */
  private viewBytes(index: number, what: string): { bytes: Uint8Array; stride: number | undefined } {
    const decoded = this.decodedViews.get(index);
    if (decoded !== undefined) return { bytes: decoded.bytes, stride: decoded.stride };
    const view = this.views[indexOf(index, this.views.length, `${what}.bufferView`)];
    if (!isRecord(view)) throw new GltfError('GLTF_MALFORMED', `${what}.bufferView must be an object`);
    const buffer = this.buffers.bytes(indexOf(view['buffer'], Number.MAX_SAFE_INTEGER, `${what} bufferView.buffer`));
    const offset = nonNegative(view['byteOffset'], `${what} bufferView.byteOffset`);
    const length = nonNegative(view['byteLength'], `${what} bufferView.byteLength`, false);
    if (offset + length > buffer.length) throw new GltfError('GLTF_BAD_ACCESSOR', `${what} bufferView runs past its buffer`);
    const declared = view['byteStride'];
    return {
      bytes: buffer.subarray(offset, offset + length),
      stride: declared === undefined ? undefined : nonNegative(declared, `${what} bufferView.byteStride`, false),
    };
  }

  private layout(index: number, type: AccessorType, componentTypes: readonly number[]): Layout {
    const what = `accessors[${index}]`;
    const accessor = this.accessors[indexOf(index, this.accessors.length, 'accessor index')];
    if (!isRecord(accessor)) throw new GltfError('GLTF_MALFORMED', `${what} must be an object`);
    if (accessor['type'] !== type)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what}.type must be ${type}, got ${JSON.stringify(accessor['type'])}`);
    const componentType = accessor['componentType'];
    if (typeof componentType !== 'number' || !componentTypes.includes(componentType))
      throw new GltfError(
        'GLTF_UNSUPPORTED',
        `${what}.componentType ${JSON.stringify(componentType)} is not supported here (need ${componentTypes.join(' / ')})`,
      );
    const count = accessor['count'];
    if (typeof count !== 'number' || !Number.isInteger(count) || count < 1)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what}.count must be a positive integer`);
    const sparse = accessor['sparse'] === undefined ? null : isRecord(accessor['sparse']) ? accessor['sparse'] : null;
    if (accessor['sparse'] !== undefined && sparse === null) throw new GltfError('GLTF_MALFORMED', `${what}.sparse must be an object`);
    const normalized = accessor['normalized'] === true;
    if (accessor['bufferView'] === undefined) {
      if (sparse === null) throw new GltfError('GLTF_BAD_ACCESSOR', `${what} has no bufferView and no sparse data`);
      return { bytes: new Uint8Array(0), start: 0, stride: 0, count, componentType, normalized, sparse };
    }
    const { bytes, stride: declared } = this.viewBytes(indexOf(accessor['bufferView'], this.views.length, `${what}.bufferView`), what);
    const width = (COMPONENT_BYTES[componentType] ?? 4) * COMPONENTS[type];
    const stride = declared === undefined || declared === 0 ? width : declared;
    if (stride < width)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what} bufferView.byteStride ${stride} is smaller than one element (${width})`);
    const offset = nonNegative(accessor['byteOffset'], `${what}.byteOffset`);
    if (offset + (count - 1) * stride + width > bytes.length)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what} (${count} x ${type}) runs past its bufferView of ${bytes.length} bytes`);
    return { bytes, start: offset, stride, count, componentType, normalized, sparse };
  }

  /** Sparse substitution: `[element index, values offset]` pairs and the values layout of `sparse`. */
  private sparseParts(
    index: number,
    sparse: Json,
    count: number,
    type: AccessorType,
    layout: Layout,
  ): { slots: number[]; values: Float64Array } {
    const what = `accessors[${index}].sparse`;
    const n = sparse['count'];
    if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > count)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what}.count is out of range`);
    const idx = isRecord(sparse['indices']) ? sparse['indices'] : null;
    const val = isRecord(sparse['values']) ? sparse['values'] : null;
    if (idx === null || val === null) throw new GltfError('GLTF_MALFORMED', `${what} needs indices and values`);
    const indexType = idx['componentType'];
    if (typeof indexType !== 'number' || !INDEX_TYPES.includes(indexType))
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what}.indices.componentType must be an unsigned integer type`);
    const iv = this.viewBytes(indexOf(idx['bufferView'], this.views.length, `${what}.indices.bufferView`), what);
    const vv = this.viewBytes(indexOf(val['bufferView'], this.views.length, `${what}.values.bufferView`), what);
    const iStart = nonNegative(idx['byteOffset'], `${what}.indices.byteOffset`);
    const vStart = nonNegative(val['byteOffset'], `${what}.values.byteOffset`);
    const iWidth = COMPONENT_BYTES[indexType] ?? 4;
    const components = COMPONENTS[type];
    const vWidth = (COMPONENT_BYTES[layout.componentType] ?? 4) * components;
    if (iStart + n * iWidth > iv.bytes.length || vStart + n * vWidth > vv.bytes.length)
      throw new GltfError('GLTF_BAD_ACCESSOR', `${what} runs past its bufferViews`);
    const iView = new DataView(iv.bytes.buffer, iv.bytes.byteOffset, iv.bytes.byteLength);
    const vView = new DataView(vv.bytes.buffer, vv.bytes.byteOffset, vv.bytes.byteLength);
    const slots: number[] = [];
    const values = new Float64Array(n * components);
    for (let k = 0; k < n; k++) {
      const slot = readComponent(iView, iStart + k * iWidth, indexType, false);
      if (slot >= count) throw new GltfError('GLTF_BAD_ACCESSOR', `${what} index ${slot} is outside 0..${count - 1}`);
      slots.push(slot);
      for (let c = 0; c < components; c++)
        values[k * components + c] = readComponent(
          vView,
          vStart + k * vWidth + c * (COMPONENT_BYTES[layout.componentType] ?? 4),
          layout.componentType,
          layout.normalized,
        );
    }
    return { slots, values };
  }

  /** Values of an accessor of `type`, flattened, every one finite; normalized integers become floats in [-1, 1] / [0, 1]. */
  floats(index: number, type: 'VEC2' | 'VEC3' | 'VEC4'): Float64Array {
    const layout = this.layout(index, type, FLOAT_TYPES);
    const { bytes, start, stride, count, componentType, normalized, sparse } = layout;
    const components = COMPONENTS[type];
    const size = COMPONENT_BYTES[componentType] ?? 4;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Float64Array(count * components);
    if (bytes.length > 0)
      for (let i = 0; i < count; i++)
        for (let c = 0; c < components; c++) {
          const value = readComponent(view, start + i * stride + c * size, componentType, normalized);
          if (!Number.isFinite(value))
            throw new GltfError('GLTF_BAD_ACCESSOR', `accessors[${index}] holds a non-finite value at element ${i}`);
          out[i * components + c] = value;
        }
    if (sparse !== null) {
      const { slots, values } = this.sparseParts(index, sparse, count, type, layout);
      slots.forEach((slot, k) => out.set(values.subarray(k * components, (k + 1) * components), slot * components));
    }
    return out;
  }

  /** Values of an unsigned-integer SCALAR index accessor. */
  indices(index: number): Uint32Array {
    const { bytes, start, stride, count, componentType } = this.layout(index, 'SCALAR', INDEX_TYPES);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const out = new Uint32Array(count);
    for (let i = 0; i < count; i++) out[i] = readComponent(view, start + i * stride, componentType, false);
    return out;
  }
}

/** A non-negative integer (absent -> 0 unless `optional` is false, which then requires it). */
export function nonNegative(value: unknown, what: string, optional = true): number {
  if (value === undefined && optional) return 0;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0)
    throw new GltfError('GLTF_BAD_ACCESSOR', `${what} must be a non-negative integer, got ${JSON.stringify(value)}`);
  return value;
}
