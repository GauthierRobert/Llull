/**
 * Scene plan of a glTF file for import_gltf: walks the node tree of the default scene composing transforms, bakes plain mesh nodes into
 * world-space bodies, and turns EXT_mesh_gpu_instancing nodes into one prototype (component) per mesh plus one placement per TRS.
 * Every count and index is bounded; a violation throws a `GltfError` (caught in the command).
 */

import { MAX_GLTF_DEPTH, MAX_GLTF_INSTANCES, MAX_GLTF_NODES, MAX_IMPORT_BODIES, MAX_IMPORT_TRIANGLES } from '../limits';
import type { GltfAccessors } from './gltfAccessors';
import { SUPPORTED_EXTENSION } from './gltfContainer';
import { GltfError, type Json, indexOf, listAt, numbersOf, recordAt } from './gltfJson';
import { IDENTITY, type Mat4, decompose, fromTrs, multiply } from './gltfMath';
import { bakeBody } from './bakeBody';
import { readMaterials } from './gltfMaterials';
import type { MaterialWarning, Placement, PlannedBody, PlannedComponent, PlannedGroup, PlannedObject, ScenePlan } from './importPlan';
import { type Primitive, readMeshPrimitives } from './gltfPrimitives';
import type { GltfReader } from './gltfReader';
import { objectOfNode } from './gltfSceneObjects';
import { isRecord } from '../../lib/isRecord';

/** Colour of a primitive without a material colour. */
const DEFAULT_COLOR = '#9aa5b1';

/** Plan options: `hierarchy` 'keep' records a group per named node with geometry below it; `objects` also imports lights and cameras. */
export interface PlanOptions {
  /** Multiplier of every length (metres to document units). */
  readonly scale: number;
  readonly hierarchy: 'keep' | 'flatten';
  /** Rotate the glTF +Y-up frame into the model's Z-up frame (default true); false keeps the file's axes. */
  readonly yUp?: boolean;
}

/** Local matrix of a node: `matrix`, else T · R · S from its optional translation / rotation / scale. */
function localMatrix(node: Json, where: string): Mat4 {
  if (node['matrix'] !== undefined) return numbersOf(node['matrix'], 16, `${where}.matrix`);
  const t = node['translation'] === undefined ? [0, 0, 0] : numbersOf(node['translation'], 3, `${where}.translation`);
  const q = node['rotation'] === undefined ? [0, 0, 0, 1] : numbersOf(node['rotation'], 4, `${where}.rotation`);
  const s = node['scale'] === undefined ? [1, 1, 1] : numbersOf(node['scale'], 3, `${where}.scale`);
  return fromTrs(t, q, s);
}

/** The instances of an EXT_mesh_gpu_instancing node: their count and the T · R · S matrix of each (built on demand). */
interface NodeInstances {
  readonly count: number;
  matrix(i: number): Mat4;
}

/** Instances of an EXT_mesh_gpu_instancing node, or null when the node has no instancing data. */
function instanceMatrices(node: Json, accessors: GltfAccessors, where: string): NodeInstances | null {
  const extension = recordAt(recordAt(node, 'extensions', where) ?? {}, SUPPORTED_EXTENSION, `${where}.extensions`);
  if (extension === undefined) return null;
  const attributes = recordAt(extension, 'attributes', `${where}.${SUPPORTED_EXTENSION}`) ?? {};
  const read = (name: string, type: 'VEC3' | 'VEC4'): Float64Array | undefined =>
    attributes[name] === undefined ? undefined : accessors.floats(indexOf(attributes[name], accessors.length, `${where} ${name}`), type);
  const translation = read('TRANSLATION', 'VEC3');
  const rotation = read('ROTATION', 'VEC4');
  const scale = read('SCALE', 'VEC3');
  const counts = [translation && translation.length / 3, rotation && rotation.length / 4, scale && scale.length / 3].filter(
    (count): count is number => count !== undefined,
  );
  const count = counts[0] ?? 0;
  if (counts.length === 0 || counts.some((c) => c !== count))
    throw new GltfError('GLTF_MALFORMED', `${where}: TRANSLATION / ROTATION / SCALE accessors must exist and have the same count`);
  if (count > MAX_GLTF_INSTANCES) throw new GltfError('GLTF_LIMIT', `${where} has ${count} instances (limit ${MAX_GLTF_INSTANCES})`);
  return {
    count,
    matrix: (i) =>
      fromTrs(
        translation ? Array.from(translation.subarray(i * 3, i * 3 + 3)) : [0, 0, 0],
        rotation ? Array.from(rotation.subarray(i * 4, i * 4 + 4)) : [0, 0, 0, 1],
        scale ? Array.from(scale.subarray(i * 3, i * 3 + 3)) : [1, 1, 1],
      ),
  };
}

/** `m` when every element is finite, else the refusal: finite factors can still multiply past the double range. */
function checkedMatrix(m: Mat4, where: string): Mat4 {
  if (!m.every(Number.isFinite)) throw new GltfError('GLTF_LIMIT', `${where}: the composed transform overflows`);
  return m;
}

/** The frame change into the document: `scale` multiplies lengths; `yUp` maps glTF (x, y, z) -> llull (x, -z, y), its inverse being (x, z, -y) / scale. */
function frameMatrices(scale: number, yUp: boolean): { into: Mat4; back: Mat4 } {
  if (!yUp)
    return scale === 1
      ? { into: IDENTITY, back: IDENTITY }
      : {
          into: fromTrs([0, 0, 0], [0, 0, 0, 1], [scale, scale, scale]),
          back: fromTrs([0, 0, 0], [0, 0, 0, 1], [1 / scale, 1 / scale, 1 / scale]),
        };
  const k = 1 / scale;
  return { into: [scale, 0, 0, 0, 0, 0, scale, 0, 0, -scale, 0, 0, 0, 0, 0, 1], back: [k, 0, 0, 0, 0, 0, -k, 0, 0, k, 0, 0, 0, 0, 0, 1] };
}

/**
 * Plans the import of an opened glTF file: `scale` multiplies every length (metres to document units); `yUp` rotates the glTF Y-up frame into the
 * model's Z-up frame. Instanced prototypes are baked in the document frame and their instances placed by `into · M · back`; lights and cameras are
 * placed through the same frame.
 */
export function planGltfScene(reader: GltfReader, options: PlanOptions): ScenePlan {
  const { json, accessors } = reader;
  const { scale, hierarchy } = options;
  const { into, back } = frameMatrices(scale, options.yUp ?? true);
  const nodes = listAt(json, 'nodes', 'glTF');
  const meshes = listAt(json, 'meshes', 'glTF');
  const { specs, specOf, warnings: materialWarnings } = readMaterials(json);
  const warnings: MaterialWarning[] = [...materialWarnings];
  const primitiveCache = new Map<number, { primitives: Primitive[]; skipped: number }>();
  const componentCache = new Map<number, PlannedComponent | null>();
  const placements: Placement[] = [];
  const components: PlannedComponent[] = [];
  const groups: PlannedGroup[] = [];
  const objects: PlannedObject[] = [];
  let triangleCount = 0;
  let skippedPrimitives = 0;
  let skippedInstances = 0;
  let visited = 0;
  let bodies = 0;

  const readMesh = (meshIndex: number): { primitives: Primitive[]; skipped: number } => {
    const known = primitiveCache.get(meshIndex);
    if (known !== undefined) return known;
    const read = readMeshPrimitives(reader, meshIndex, specs, specOf);
    primitiveCache.set(meshIndex, read);
    return read;
  };

  const countTriangles = (n: number): void => {
    triangleCount += n;
    if (triangleCount > MAX_IMPORT_TRIANGLES)
      throw new GltfError('GLTF_LIMIT', `more than MAX_IMPORT_TRIANGLES (${MAX_IMPORT_TRIANGLES}) triangles`);
  };

  /** A primitive baked through `m` (winding flipped and normals mirrored when `m` mirrors). */
  const bake = (name: string, primitive: Primitive, m: Mat4): PlannedBody =>
    bakeBody(
      name,
      primitive,
      primitive.material === null ? DEFAULT_COLOR : (specs[primitive.material]?.color ?? DEFAULT_COLOR),
      primitive.material,
      m,
      (what) => {
        throw new GltfError('GLTF_LIMIT', `${what}: the transform overflows the coordinates of the mesh`);
      },
    );

  const placeBodies = (name: string, meshIndex: number, m: Mat4): void => {
    const { primitives, skipped } = readMesh(meshIndex);
    skippedPrimitives += skipped;
    for (const [k, primitive] of primitives.entries()) {
      bodies++;
      if (bodies > MAX_IMPORT_BODIES) throw new GltfError('GLTF_LIMIT', `more than MAX_IMPORT_BODIES (${MAX_IMPORT_BODIES}) mesh bodies`);
      countTriangles(primitive.indices.length / 3);
      placements.push({ kind: 'body', body: bake(primitives.length > 1 ? `${name}/${k}` : name, primitive, multiply(into, m)) });
    }
  };

  const componentOf = (name: string, meshIndex: number): PlannedComponent | null => {
    if (componentCache.has(meshIndex)) return componentCache.get(meshIndex) ?? null;
    const { primitives, skipped } = readMesh(meshIndex);
    skippedPrimitives += skipped;
    let component: PlannedComponent | null = null;
    if (primitives.length > 0) {
      for (const primitive of primitives) countTriangles(primitive.indices.length / 3);
      component = { name, bodies: primitives.map((primitive, k) => bake(primitives.length > 1 ? `${name}/${k}` : name, primitive, into)) };
      components.push(component);
    }
    componentCache.set(meshIndex, component);
    return component;
  };

  const placeMeshNode = (node: Json, where: string, world: Mat4): void => {
    const meshIndex = indexOf(node['mesh'], meshes.length, `${where}.mesh`);
    const mesh = meshes[meshIndex];
    if (!isRecord(mesh)) throw new GltfError('GLTF_MALFORMED', `meshes[${meshIndex}] must be an object`);
    const meshName = mesh['name'];
    const name =
      typeof node['name'] === 'string' && node['name'] !== ''
        ? node['name']
        : typeof meshName === 'string' && meshName !== ''
          ? meshName
          : `mesh ${meshIndex}`;
    const instances = instanceMatrices(node, accessors, where);
    if (instances === null) {
      placeBodies(name, meshIndex, world);
      return;
    }
    const component = componentOf(name, meshIndex);
    for (let i = 0; component !== null && i < instances.count; i++) {
      if (placements.length >= MAX_GLTF_INSTANCES)
        throw new GltfError('GLTF_LIMIT', `more than ${MAX_GLTF_INSTANCES} placed instances / bodies`);
      const product = checkedMatrix(multiply(world, instances.matrix(i)), `${where} instance ${i}`);
      const placed = decompose(multiply(multiply(into, product), back));
      if (placed === 'degenerate') skippedInstances++;
      else if (typeof placed === 'string') placeBodies(name, meshIndex, product);
      else if ([...placed.position, ...placed.rotation, ...placed.scale].every(Number.isFinite))
        placements.push({ kind: 'instance', component, ...placed });
      else throw new GltfError('GLTF_LIMIT', `${where} instance ${i}: the transform overflows`);
    }
  };

  const visit = (nodeIndex: number, parent: Mat4, depth: number): void => {
    visited++;
    if (visited > MAX_GLTF_NODES) throw new GltfError('GLTF_LIMIT', `the scene expands to more than ${MAX_GLTF_NODES} nodes`);
    if (depth > MAX_GLTF_DEPTH) throw new GltfError('GLTF_LIMIT', `node tree deeper than ${MAX_GLTF_DEPTH} levels (or a cycle)`);
    const where = `nodes[${nodeIndex}]`;
    const node = nodes[nodeIndex];
    if (!isRecord(node)) throw new GltfError('GLTF_MALFORMED', `${where} must be an object`);
    const world = checkedMatrix(multiply(parent, localMatrix(node, where)), where);
    const from = placements.length;
    if (node['mesh'] !== undefined) placeMeshNode(node, where, world);
    const object = objectOfNode(json, node, multiply(into, world), where, warnings);
    if (object !== null) objects.push(object);
    for (const child of listAt(node, 'children', where)) visit(indexOf(child, nodes.length, `${where}.children[]`), world, depth + 1);
    const name = node['name'];
    if (hierarchy === 'keep' && typeof name === 'string' && name !== '' && placements.length - from >= 2)
      groups.push({ name, from, to: placements.length });
  };

  const sceneRoots = (): number[] => {
    const scenes = listAt(json, 'scenes', 'glTF');
    if (scenes.length > 0) {
      const scene = scenes[json['scene'] === undefined ? 0 : indexOf(json['scene'], scenes.length, 'glTF.scene')];
      if (!isRecord(scene)) throw new GltfError('GLTF_MALFORMED', 'the default scene must be an object');
      return listAt(scene, 'nodes', 'scene').map((n) => indexOf(n, nodes.length, 'scene.nodes[]'));
    }
    const children = new Set(nodes.flatMap((node) => (isRecord(node) ? listAt(node, 'children', 'node') : [])));
    return nodes.flatMap((_, i) => (children.has(i) ? [] : [i]));
  };

  for (const nodeIndex of sceneRoots()) visit(nodeIndex, IDENTITY, 0);
  return { placements, components, groups, materials: specs, objects, warnings, triangleCount, skippedPrimitives, skippedInstances };
}
