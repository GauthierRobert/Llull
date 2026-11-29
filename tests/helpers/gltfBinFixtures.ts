/** A growing glTF binary buffer for tests: bufferViews and accessors appended, a GLB assembled at the end. */

import { glb, type JsonObject } from './gltfFixtures';

const pad4 = (n: number): number => (4 - (n % 4)) % 4;

export class GltfBin {
  readonly chunks: Uint8Array[] = [];
  readonly views: JsonObject[] = [];
  readonly accessors: JsonObject[] = [];
  private size = 0;

  /** Appends `data` (4-byte aligned) as a bufferView; returns its index. */
  view(data: Uint8Array, extra: JsonObject = {}): number {
    this.size += pad4(this.size);
    const padded = new Uint8Array(this.size - this.chunks.reduce((n, c) => n + c.length, 0));
    if (padded.length > 0) this.chunks.push(padded);
    this.views.push({ buffer: 0, byteOffset: this.size, byteLength: data.length, ...extra });
    this.chunks.push(data);
    this.size += data.length;
    return this.views.length - 1;
  }

  /** A FLOAT accessor over `values`; returns its index. */
  floats(values: readonly number[], type: 'SCALAR' | 'VEC2' | 'VEC3' | 'VEC4'): number {
    const bytes = new Uint8Array(values.length * 4);
    values.forEach((v, i) => new DataView(bytes.buffer).setFloat32(i * 4, v, true));
    const width = { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4 }[type];
    return this.accessor(this.view(bytes), 5126, values.length / width, type);
  }

  /** An accessor over bufferView `view`. */
  accessor(view: number, componentType: number, count: number, type: string, extra: JsonObject = {}): number {
    this.accessors.push({ bufferView: view, componentType, count, type, ...extra });
    return this.accessors.length - 1;
  }

  /** UNSIGNED_SHORT index accessor. */
  indices(values: readonly number[]): number {
    const bytes = new Uint8Array(values.length * 2);
    values.forEach((v, i) => new DataView(bytes.buffer).setUint16(i * 2, v, true));
    return this.accessor(this.view(bytes), 5123, values.length, 'SCALAR');
  }

  bytes(): Uint8Array {
    const out = new Uint8Array(this.chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const chunk of this.chunks) {
      out.set(chunk, at);
      at += chunk.length;
    }
    return out;
  }

  /** The GLB of `json` with this buffer (bufferViews, accessors and the buffer filled in). */
  glb(json: JsonObject): Uint8Array {
    const bin = this.bytes();
    return glb(
      { asset: { version: '2.0' }, bufferViews: this.views, accessors: this.accessors, buffers: [{ byteLength: bin.length }], ...json },
      bin,
    );
  }
}

export const TRIANGLE = [0, 0, 0, 1, 0, 0, 0, 1, 0];
