/**
 * glTF 2.0 document builder: one binary buffer holding vertex attributes and PNG images (each view 4-byte aligned), with accessors,
 * textures (one shared REPEAT sampler), materials, meshes and nodes (roots, or children of empty parent nodes such as entity groups). Used
 * by the export scene (./gltfScene).
 */

import { tupleExtent } from '../../lib/extent';
import { GPU_INSTANCING_EXTENSION, type PackedInstances } from './gltfInstancing';

/** Component-wise min/max of a flat array of `components`-tuples (all-zero when empty). */
function bounds(data: Float32Array, components: number): { min: number[]; max: number[] } {
  const { min, max } = tupleExtent(data, components);
  return Number.isFinite(min[0]) ? { min, max } : { min: min.map(() => 0), max: max.map(() => 0) };
}

/** Accumulates glTF arrays and the BIN payload; `result()` returns the JSON (no buffer uri) + BIN. */
export class GltfBuilder {
  private readonly chunks: Uint8Array[] = [];
  private byteOffset = 0;
  private readonly accessors: Array<Record<string, unknown>> = [];
  /** Accessor of each instance array already written: nodes sharing one TRS table share its accessors. */
  private readonly instanceAccessors = new WeakMap<Float32Array, number>();
  private readonly bufferViews: Array<Record<string, unknown>> = [];
  private readonly images: Array<Record<string, unknown>> = [];
  private readonly textures: Array<Record<string, unknown>> = [];
  private readonly materials: Array<Record<string, unknown>> = [];
  private readonly materialIndex = new Map<string, number>();
  private readonly meshes: Array<Record<string, unknown>> = [];
  private readonly nodes: Array<Record<string, unknown> & { children?: number[] }> = [];
  private readonly roots: number[] = [];
  private readonly extensionsUsed = new Set<string>();

  private view(bytes: Uint8Array, target?: number): number {
    const padding = (4 - (this.byteOffset % 4)) % 4;
    if (padding > 0) {
      this.chunks.push(new Uint8Array(padding));
      this.byteOffset += padding;
    }
    this.bufferViews.push({
      buffer: 0,
      byteOffset: this.byteOffset,
      byteLength: bytes.byteLength,
      ...(target !== undefined ? { target } : {}),
    });
    this.chunks.push(bytes);
    this.byteOffset += bytes.byteLength;
    return this.bufferViews.length - 1;
  }

  /** FLOAT accessor of `components`-vectors (VEC2 / VEC3); `withBounds` adds min/max (POSITION). */
  vertexData(data: Float32Array, components: 2 | 3, withBounds = false): number {
    const view = this.view(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 34962);
    this.accessors.push({
      bufferView: view,
      componentType: 5126,
      count: data.length / components,
      type: components === 2 ? 'VEC2' : 'VEC3',
      ...(withBounds ? bounds(data, components) : {}),
    });
    return this.accessors.length - 1;
  }

  /** FLOAT accessor of per-instance `components`-vectors (EXT_mesh_gpu_instancing attribute: no vertex-buffer target, no bounds). */
  instanceData(data: Float32Array, components: 3 | 4): number {
    const known = this.instanceAccessors.get(data);
    if (known !== undefined) return known;
    const view = this.view(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
    this.accessors.push({
      bufferView: view,
      componentType: 5126,
      count: data.length / components,
      type: components === 3 ? 'VEC3' : 'VEC4',
    });
    this.instanceAccessors.set(data, this.accessors.length - 1);
    return this.accessors.length - 1;
  }

  /** SCALAR index accessor (UNSIGNED_SHORT / UNSIGNED_INT by array type) for indexed triangles. */
  indexData(indices: Uint16Array | Uint32Array): number {
    const view = this.view(new Uint8Array(indices.buffer, indices.byteOffset, indices.byteLength), 34963);
    this.accessors.push({
      bufferView: view,
      componentType: indices instanceof Uint16Array ? 5123 : 5125,
      count: indices.length,
      type: 'SCALAR',
    });
    return this.accessors.length - 1;
  }

  /** Texture index of an embedded PNG image (repeat-wrapped, mipmapped). */
  texture(png: Uint8Array): number {
    this.images.push({ bufferView: this.view(png), mimeType: 'image/png' });
    this.textures.push({ sampler: 0, source: this.images.length - 1 });
    return this.textures.length - 1;
  }

  /** Material index for `key`, built once by `make` (which may add textures / extensions). */
  material(key: string, make: () => Record<string, unknown>): number {
    const existing = this.materialIndex.get(key);
    if (existing !== undefined) return existing;
    this.materials.push(make());
    this.materialIndex.set(key, this.materials.length - 1);
    return this.materials.length - 1;
  }

  useExtension(name: string): void {
    this.extensionsUsed.add(name);
  }

  /** Attach a new node under `parent` (a node index), or as a scene root. */
  private attach(node: Record<string, unknown>, parent: number | undefined): number {
    const index = this.nodes.push(node) - 1;
    const owner = parent === undefined ? undefined : this.nodes[parent];
    if (owner === undefined) this.roots.push(index);
    else (owner.children ??= []).push(index);
    return index;
  }

  /** An empty parent node (e.g. an entity group); returns its index. */
  node(name: string, parent?: number): number {
    return this.attach({ name }, parent);
  }

  /** One triangle mesh (indexed when `indices` is an index accessor); returns its index for one or more nodes. */
  addMesh(name: string, attributes: Record<string, number>, material: number, indices?: number): number {
    this.meshes.push({ name, primitives: [{ attributes, ...(indices !== undefined ? { indices } : {}), mode: 4, material }] });
    return this.meshes.length - 1;
  }

  /** A node showing `mesh` (under `parent`, else a scene root), placed by a column-major `matrix` when given. */
  meshNode(name: string, mesh: number, extras: Record<string, unknown>, parent?: number, matrix?: readonly number[] | null): void {
    this.attach({ name, mesh, ...(matrix ? { matrix } : {}), extras }, parent);
  }

  /** A node drawing `mesh` once per instance of `packed` through EXT_mesh_gpu_instancing (marks the extension as used). */
  instancedNode(name: string, mesh: number, extras: Record<string, unknown>, packed: PackedInstances, parent?: number): void {
    const attributes: Record<string, number> = { TRANSLATION: this.instanceData(packed.TRANSLATION, 3) };
    if (packed.ROTATION !== undefined) attributes['ROTATION'] = this.instanceData(packed.ROTATION, 4);
    if (packed.SCALE !== undefined) attributes['SCALE'] = this.instanceData(packed.SCALE, 3);
    this.useExtension(GPU_INSTANCING_EXTENSION);
    this.attach({ name, mesh, extensions: { [GPU_INSTANCING_EXTENSION]: { attributes } }, extras }, parent);
  }

  /** One triangle mesh and its node (under `parent`, else a scene root). */
  mesh(name: string, attributes: Record<string, number>, material: number, extras: Record<string, unknown>, parent?: number): void {
    this.meshNode(name, this.addMesh(name, attributes, material), extras, parent);
  }

  /** The glTF JSON (no buffer uri; empty lists omitted, as glTF requires) and its BIN payload. */
  result(): { json: Record<string, unknown>; bin: Uint8Array; nodeCount: number; materialCount: number } {
    const bin = new Uint8Array(this.byteOffset);
    let offset = 0;
    for (const chunk of this.chunks) {
      bin.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const textured = this.textures.length > 0;
    return {
      json: {
        asset: { version: '2.0', generator: 'llull' },
        ...(this.extensionsUsed.size > 0 ? { extensionsUsed: [...this.extensionsUsed] } : {}),
        scene: 0,
        scenes: [{ nodes: this.roots }],
        ...(this.nodes.length > 0 ? { nodes: this.nodes } : {}),
        ...(this.meshes.length > 0 ? { meshes: this.meshes } : {}),
        ...(this.materials.length > 0 ? { materials: this.materials } : {}),
        ...(textured
          ? { images: this.images, textures: this.textures, samplers: [{ magFilter: 9729, minFilter: 9987, wrapS: 10497, wrapT: 10497 }] }
          : {}),
        ...(this.accessors.length > 0 ? { accessors: this.accessors } : {}),
        ...(this.bufferViews.length > 0 ? { bufferViews: this.bufferViews } : {}),
        ...(bin.byteLength > 0 ? { buffers: [{ byteLength: bin.byteLength }] } : {}),
      },
      bin,
      nodeCount: this.nodes.length,
      materialCount: this.materials.length,
    };
  }
}
