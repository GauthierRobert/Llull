/**
 * Scene plan of a USD stage for import_usd: walks the default prim (else every root prim) composing xform ops, bakes Mesh prims into world-space bodies,
 * turns instanceable references and PointInstancer points into placements of components (one per prototype prim), reads bound materials, lights and cameras.
 * Invisible and inactive prims are skipped; a named prim with at least 2 placements below it becomes a group. Every count is bounded (USD_LIMIT).
 */

import { MAX_GLTF_DEPTH, MAX_GLTF_INSTANCES, MAX_GLTF_NODES, MAX_IMPORT_BODIES, MAX_IMPORT_TRIANGLES } from '../../limits';
import { appendAll } from '../../../lib/appendAll';
import { bakeBody } from '../bakeBody';
import { IDENTITY, type Mat4, decompose, fromTrs, multiply } from '../gltfMath';
import type {
  MaterialSpec,
  MaterialWarning,
  Placement,
  PlannedBody,
  PlannedArray,
  PlannedComponent,
  PlannedGroup,
  PlannedObject,
  ScenePlan,
} from '../importPlan';
import type { Vec3 } from '../../../model/types';
import { linearHex } from '../colorSpace';
import { UsdError } from './usdaLexer';
import { readMesh } from './usdMeshIn';
import { readUsdMaterial } from './usdMaterialsIn';
import { cameraFieldsOf, isLightPrim, lightFieldsOf } from './usdObjectsIn';
import type { Stage, StagePrim } from './usdStage';
import { type ValueReader, firstTarget } from './usdValues';
import { localMatrix } from './usdXformIn';

const DEFAULT_COLOR = '#9aa5b1';
/** Distinct (prototype, scale) arrays one PointInstancer may make; points of further scales stay instance entities. */
const MAX_ARRAYS_PER_INSTANCER = 64;
const SKIPPED_TYPES = new Set([
  'Material',
  'Shader',
  'NodeGraph',
  'GeomSubset',
  'SkelRoot',
  'Skeleton',
  'BasisCurves',
  'Points',
  'NurbsPatch',
]);

export interface UsdPlanOptions {
  /** Multiplier of every length (file units to document units, times the `scale` param). */
  readonly scale: number;
  readonly hierarchy: 'keep' | 'flatten';
}

const checked = (m: Mat4, path: string): Mat4 => {
  if (!m.every(Number.isFinite)) throw new UsdError('USD_LIMIT', `${path}: the composed transform overflows`);
  return m;
};

/** Position and Euler XYZ of a world matrix (a sheared / mirrored one keeps only the translation). */
function placementOf(world: Mat4): { position: [number, number, number]; rotation: [number, number, number] } {
  const placed = decompose(world);
  if (typeof placed === 'string') return { position: [world[12] ?? 0, world[13] ?? 0, world[14] ?? 0], rotation: [0, 0, 0] };
  return {
    position: [placed.position[0], placed.position[1], placed.position[2]],
    rotation: [placed.rotation[0], placed.rotation[1], placed.rotation[2]],
  };
}

interface Sink {
  /** Receives each baked body; instances are placed when `placeInstance` is set, else expanded into bodies. */
  readonly body: (body: PlannedBody) => void;
  readonly instances: boolean;
}

/** Plans the import of `stage`. */
export function planUsdScene(stage: Stage, reader: ValueReader, options: UsdPlanOptions): ScenePlan {
  const placements: Placement[] = [];
  const components: PlannedComponent[] = [];
  const groups: PlannedGroup[] = [];
  const arrays: PlannedArray[] = [];
  let arrayMembers = 0;
  const objects: PlannedObject[] = [];
  const specs: MaterialSpec[] = [];
  const specIndex = new Map<string, number>();
  const materialOfPath = new Map<string, number | null>();
  const componentCache = new Map<string, PlannedComponent | null>();
  const warnings: MaterialWarning[] = [];
  const budget = { remaining: MAX_IMPORT_TRIANGLES };
  let triangleCount = 0;
  let skippedPrimitives = 0;
  let skippedInstances = 0;
  let visited = 0;
  let bodies = 0;

  const materialOf = (path: string | null): number | null => {
    if (path === null) return null;
    if (materialOfPath.has(path)) return materialOfPath.get(path) ?? null;
    const material = stage.at(path);
    const read = material === null || material.typeName !== 'Material' ? null : readUsdMaterial(stage, reader, material);
    let index: number | null = null;
    if (read !== null) {
      appendAll(warnings, read.warnings);
      const key = JSON.stringify(read.spec);
      index = specIndex.get(key) ?? null;
      if (index === null) {
        index = specs.length;
        specs.push(read.spec);
        specIndex.set(key, index);
      }
    }
    materialOfPath.set(path, index);
    return index;
  };

  const meshBody = (prim: StagePrim, world: Mat4, binding: string | null): PlannedBody | null => {
    const before = budget.remaining;
    const mesh = readMesh(prim, reader, budget);
    if (mesh === null) {
      skippedPrimitives++;
      return null;
    }
    triangleCount += before - budget.remaining;
    const material = materialOf(binding);
    const display = reader.tuples(prim, 'primvars:displayColor', 3);
    const color =
      material !== null
        ? (specs[material]?.color ?? DEFAULT_COLOR)
        : display !== undefined && display.length >= 3
          ? linearHex(display[0] ?? 0, display[1] ?? 0, display[2] ?? 0)
          : DEFAULT_COLOR;
    const parent = prim.name === 'geom' ? prim.path.split('/').slice(-2, -1)[0] : undefined;
    return bakeBody(parent ?? prim.name, mesh, color, material, world, (what) => {
      throw new UsdError('USD_LIMIT', `${what}: the transform overflows the coordinates of the mesh`);
    });
  };

  const componentOf = (path: string): PlannedComponent | null => {
    if (componentCache.has(path)) return componentCache.get(path) ?? null;
    componentCache.set(path, null);
    const prototype = stage.at(path);
    if (prototype === null) return null;
    const collected: PlannedBody[] = [];
    const sink: Sink = { body: (b) => collected.push(b), instances: false };
    for (const child of prototype.children) walk(child, IDENTITY, 1, firstTarget(prototype, 'material:binding'), sink);
    const component = collected.length === 0 ? null : { name: prototype.name, bodies: collected };
    if (component !== null) components.push(component);
    componentCache.set(path, component);
    return component;
  };

  const emitBody = (sink: Sink, body: PlannedBody | null): void => {
    if (body === null) return;
    if (sink.instances) {
      bodies++;
      if (bodies > MAX_IMPORT_BODIES) throw new UsdError('USD_LIMIT', `more than MAX_IMPORT_BODIES (${MAX_IMPORT_BODIES}) mesh bodies`);
    }
    sink.body(body);
  };

  const placeComponent = (component: PlannedComponent, world: Mat4, sink: Sink, path: string): void => {
    if (placements.length + arrayMembers >= MAX_GLTF_INSTANCES)
      throw new UsdError('USD_LIMIT', `more than ${MAX_GLTF_INSTANCES} placed instances / bodies`);
    const placed = decompose(world);
    if (sink.instances && typeof placed !== 'string') {
      placements.push({ kind: 'instance', component, ...placed });
      return;
    }
    if (placed === 'degenerate') {
      skippedInstances++;
      return;
    }
    // a mirrored / sheared placement, or an instance inside a prototype, is baked into bodies
    for (const body of component.bodies)
      emitBody(
        sink,
        bakeBody(
          body.name,
          { positions: body.positions, indices: body.indices, uvs: body.uvs ?? null, normals: body.normals ?? null },
          body.color,
          body.material,
          world,
          (what) => {
            throw new UsdError('USD_LIMIT', `${path}/${what}: the transform overflows`);
          },
        ),
      );
  };

  /** One array per (prototype, scale) of a PointInstancer: a member is a packed `position, Euler XYZ` row. */
  const pointInstancer = (prim: StagePrim, world: Mat4, sink: Sink): void => {
    const positions = reader.tuples(prim, 'positions', 3);
    const prototypes = (prim.relationships.get('prototypes') ?? []).map((path) => componentOf(path));
    if (positions === undefined || prototypes.length === 0) {
      skippedPrimitives++;
      return;
    }
    const count = positions.length / 3;
    if (count > MAX_GLTF_INSTANCES) throw new UsdError('USD_LIMIT', `${prim.path} has ${count} instances (limit ${MAX_GLTF_INSTANCES})`);
    const quats = reader.tuples(prim, 'orientationsf', 4) ?? reader.tuples(prim, 'orientations', 4);
    const scales = reader.tuples(prim, 'scales', 3);
    const indices = reader.numbers(prim, 'protoIndices') ?? [];
    const ids = reader.numbers(prim, 'ids');
    const hidden = new Set(reader.numbers(prim, 'invisibleIds') ?? []);
    const groups = new Map<string, { component: PlannedComponent; scale: Vec3; rows: number[] }>();
    let hiddenCount = 0;
    for (let i = 0; i < count; i++) {
      if (hidden.size > 0 && hidden.has(ids?.[i] ?? i)) {
        hiddenCount++;
        continue;
      }
      const protoIndex = indices[i] ?? 0;
      const component = prototypes[protoIndex] ?? null;
      if (component === null) continue;
      const q =
        quats === undefined ? [0, 0, 0, 1] : [quats[i * 4 + 1] ?? 0, quats[i * 4 + 2] ?? 0, quats[i * 4 + 3] ?? 0, quats[i * 4] ?? 1];
      const local = fromTrs([positions[i * 3] ?? 0, positions[i * 3 + 1] ?? 0, positions[i * 3 + 2] ?? 0], q, [
        scales?.[i * 3] ?? 1,
        scales?.[i * 3 + 1] ?? 1,
        scales?.[i * 3 + 2] ?? 1,
      ]);
      const composed = checked(multiply(world, local), `${prim.path} point ${i}`);
      const placed = decompose(composed);
      if (!sink.instances || typeof placed === 'string') {
        placeComponent(component, composed, sink, prim.path);
        continue;
      }
      const round = (c: number): number => Number(c.toPrecision(9));
      const scale: Vec3 = [round(placed.scale[0]), round(placed.scale[1]), round(placed.scale[2])];
      const key = `${protoIndex}|${scale.join(',')}`;
      let group = groups.get(key);
      if (group === undefined) {
        if (groups.size >= MAX_ARRAYS_PER_INSTANCER) {
          placeComponent(component, composed, sink, prim.path);
          continue;
        }
        group = { component, scale, rows: [] };
        groups.set(key, group);
      }
      const [px, py, pz] = placed.position;
      const [rx, ry, rz] = placed.rotation;
      group.rows.push(px, py, pz, rx, ry, rz);
      arrayMembers++;
      if (placements.length + arrayMembers > MAX_GLTF_INSTANCES)
        throw new UsdError('USD_LIMIT', `more than ${MAX_GLTF_INSTANCES} placed instances / bodies`);
    }
    if (hiddenCount > 0)
      reader.warn('USD_INVISIBLE_POINTS_SKIPPED', `${prim.path}: ${hiddenCount} point(s) listed in invisibleIds were not imported`);
    const suffix = groups.size > 1;
    let n = 0;
    for (const group of groups.values())
      arrays.push({
        name: suffix ? `${prim.name}_${n++}` : prim.name,
        component: group.component,
        scale: group.scale,
        table: Float64Array.from(group.rows),
      });
  };

  function walk(prim: StagePrim, parent: Mat4, depth: number, inherited: string | null, sink: Sink): void {
    visited++;
    if (visited > MAX_GLTF_NODES) throw new UsdError('USD_LIMIT', `the stage expands to more than ${MAX_GLTF_NODES} prims`);
    if (depth > MAX_GLTF_DEPTH) throw new UsdError('USD_LIMIT', `prims nested deeper than ${MAX_GLTF_DEPTH} levels`);
    if (prim.metadata['active'] === false || reader.string(prim, 'visibility') === 'invisible') return;
    const world = checked(multiply(parent, localMatrix(prim, reader)), prim.path);
    const binding = firstTarget(prim, 'material:binding') ?? inherited;
    const from = placements.length;
    if (prim.instanceOf !== null && sink.instances) {
      const component = componentOf(prim.instanceOf);
      if (component !== null) placeComponent(component, world, sink, prim.path);
    } else if (prim.typeName === 'Mesh') emitBody(sink, meshBody(prim, world, binding));
    else if (prim.typeName === 'PointInstancer') pointInstancer(prim, world, sink);
    else if (isLightPrim(prim) || prim.typeName === 'Camera') {
      const placed = placementOf(world);
      const fields = prim.typeName === 'Camera' ? cameraFieldsOf(prim, reader) : lightFieldsOf(prim, reader);
      if (fields === null)
        warnings.push({
          code: 'USD_OBJECT_SKIPPED',
          message: `${prim.path}: ${prim.typeName === 'Camera' ? 'an orthographic camera' : 'this light'} is not imported`,
        });
      else if (sink.instances)
        objects.push({ kind: prim.typeName === 'Camera' ? 'camera' : 'light', name: prim.name, fields, ...placed } as PlannedObject);
    } else if (!SKIPPED_TYPES.has(prim.typeName)) for (const child of prim.children) walk(child, world, depth + 1, binding, sink);
    if (
      sink.instances &&
      options.hierarchy === 'keep' &&
      prim.typeName !== 'Mesh' &&
      prim.typeName !== 'PointInstancer' &&
      placements.length - from >= 2
    )
      groups.push({ name: prim.name, from, to: placements.length });
  }

  const sceneSink: Sink = { body: (body) => placements.push({ kind: 'body', body }), instances: true };
  const root = options.scale === 1 ? IDENTITY : fromTrs([0, 0, 0], [0, 0, 0, 1], [options.scale, options.scale, options.scale]);
  const defaultPrim = stage.defaultPrim === null ? null : stage.at(`/${stage.defaultPrim}`);
  for (const prim of defaultPrim === null ? stage.roots() : [defaultPrim]) walk(prim, root, 1, null, sceneSink);
  const rootName = defaultPrim?.name;
  const kept = groups.filter((g) => !(g.name === rootName && g.from === 0 && g.to === placements.length) && g.name !== 'Prototypes');
  return {
    placements,
    components,
    groups: kept,
    arrays,
    materials: specs,
    objects,
    warnings,
    triangleCount,
    skippedPrimitives,
    skippedInstances,
  };
}
