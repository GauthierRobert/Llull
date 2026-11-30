/**
 * Scene graph of a USD export under `/Root`: one Xform per entity (Mesh child in the entity frame, placement as xform ops), entity groups as parent
 * Xforms, components as `instanceable` prototypes under `/Root/Prototypes` referenced by every instance prim, instance arrays as PointInstancer,
 * lights, cameras, and `/Root/Materials`. Stable order (document order); prim names sanitized and deduplicated per parent.
 */

import type { CadDocument, Component, Entity, EntityGroup, InstanceEntity } from '../../../model/types';
import { appendAll } from '../../../lib/appendAll';
import { decodedTransforms, omittedMembers } from '../../../geometry/instanceArrays';
import { INSTANCE_STRIDE, liveMemberCount } from '../../../model/instanceArray';
import { quaternionFromEulerXYZ } from '../gltfInstancing';
import type { UsdMaterials } from './usdMaterialsOut';
import { cameraBlock, lightBlock } from './usdLightsOut';
import { localMeshOf, meshBlock } from './usdMeshOut';
import { NameScope, primBlock, usdArray, usdTupleArray } from './usdText';
import { xformLines } from './usdTransform';

export const ROOT = '/Root';
const PROTOTYPES = `${ROOT}/Prototypes`;
const MATERIALS = `${ROOT}/Materials`;
const MAX_COMPONENT_DEPTH = 16;

export interface UsdSceneCounts {
  entities: number;
  meshes: number;
  triangles: number;
  instances: number;
  prototypes: number;
  instanceArrays: number;
  arrayInstances: number;
  lights: number;
  cameras: number;
  skipped: number;
}

export interface UsdScene {
  readonly lines: string[];
  readonly counts: UsdSceneCounts;
  readonly materials: UsdMaterials;
}

/** First group (document order) containing each entity id. */
function groupOwners(doc: CadDocument): ReadonlyMap<string, EntityGroup> {
  const owner = new Map<string, EntityGroup>();
  for (const group of Object.values(doc.groups))
    for (const memberId of group.memberIds) if (!owner.has(memberId)) owner.set(memberId, group);
  return owner;
}

class SceneWriter {
  readonly counts: UsdSceneCounts = {
    entities: 0,
    meshes: 0,
    triangles: 0,
    instances: 0,
    prototypes: 0,
    instanceArrays: 0,
    arrayInstances: 0,
    lights: 0,
    cameras: 0,
    skipped: 0,
  };
  private readonly protoNames = new NameScope();
  private readonly protoPaths = new Map<string, string | null>();
  private readonly protoBlocks: string[][] = [];

  constructor(
    private readonly doc: CadDocument,
    readonly materials: UsdMaterials,
  ) {}

  /** The prim of one entity (Xform + Mesh, instance reference, light, camera), or null when it exports nothing. */
  entity(name: string, entity: Entity, depth: number, count: boolean): string[] | null {
    switch (entity.kind) {
      case 'instance':
        return this.instance(name, entity, depth, count);
      case 'light':
        if (count) this.counts.lights++;
        return lightBlock(name, entity);
      case 'camera':
        if (count) this.counts.cameras++;
        return cameraBlock(name, entity);
      default: {
        const mesh = localMeshOf(entity);
        if (mesh === null) return null;
        if (count) {
          this.counts.meshes++;
          this.counts.triangles += Math.floor(mesh.indices.length / 3);
        }
        const binding = this.materials.bind(entity);
        return primBlock(
          'Xform',
          name,
          [],
          [...xformLines(entity.position, entity.rotation), ...meshBlock('geom', mesh, entity.color, binding)],
        );
      }
    }
  }

  private instance(name: string, instance: InstanceEntity, depth: number, count: boolean): string[] | null {
    const prototype = this.prototype(instance.componentId, depth);
    if (prototype === null) return null;
    if (count) this.counts.instances++;
    const binding =
      instance.materialId === undefined ? null : this.materials.bind({ color: instance.color, materialId: instance.materialId });
    return primBlock(
      'Xform',
      name,
      [
        'instanceable = true',
        `prepend references = <${prototype}>`,
        ...(binding === null ? [] : ['prepend apiSchemas = ["MaterialBindingAPI"]']),
      ],
      [
        ...xformLines(instance.position, instance.rotation, instance.scale),
        ...(binding === null ? [] : [`rel material:binding = <${binding}>`]),
      ],
    );
  }

  /** `/Root/Prototypes/<name>` of a component (built once), or null when the component is missing, empty, or part of a cycle. */
  prototype(componentId: string, depth: number): string | null {
    if (this.protoPaths.has(componentId)) return this.protoPaths.get(componentId) ?? null;
    const component: Component | undefined = Object.hasOwn(this.doc.components, componentId) ? this.doc.components[componentId] : undefined;
    if (component === undefined || depth > MAX_COMPONENT_DEPTH) return null;
    this.protoPaths.set(componentId, null);
    const names = new NameScope();
    const children: string[] = [];
    for (const childId of component.order) {
      const child = component.entities[childId];
      if (child === undefined || child.kind === 'light' || child.kind === 'camera') continue;
      const lines = this.entity(names.take(child.name ?? child.id), child, depth + 1, false);
      if (lines !== null) appendAll(children, lines);
    }
    if (children.length === 0) return null;
    const name = this.protoNames.take(component.name);
    const path = `${PROTOTYPES}/${name}`;
    this.protoPaths.set(componentId, path);
    this.protoBlocks.push(primBlock('Xform', name, [], children));
    this.counts.prototypes++;
    return path;
  }

  /** PointInstancer prims of the document's instance arrays. */
  arrays(names: NameScope): string[] {
    const lines: string[] = [];
    for (const array of Object.values(this.doc.instanceArrays ?? {})) {
      const table = decodedTransforms(array);
      const prototype = this.prototype(array.componentId, 0);
      if (table === null || prototype === null) {
        this.counts.skipped++;
        continue;
      }
      const [sx, sy, sz] = array.scale ?? [1, 1, 1];
      const positions: number[] = [];
      const quaternions: number[] = [];
      const scales: number[] = [];
      const omitted = omittedMembers(array);
      const live = liveMemberCount(array);
      for (let i = 0; i < array.count; i++) {
        if (omitted.has(i)) continue;
        const at = i * INSTANCE_STRIDE;
        const [x, y, z, w] = quaternionFromEulerXYZ([table[at + 3] ?? 0, table[at + 4] ?? 0, table[at + 5] ?? 0]);
        positions.push(table[at] ?? 0, table[at + 1] ?? 0, table[at + 2] ?? 0);
        quaternions.push(w, x, y, z);
        scales.push(sx, sy, sz);
      }
      this.counts.instanceArrays++;
      this.counts.arrayInstances += live;
      appendLines(
        lines,
        primBlock(
          'PointInstancer',
          names.take(array.name),
          [],
          [
            `rel prototypes = [<${prototype}>]`,
            `int[] protoIndices = ${usdArray(new Array<number>(live).fill(0))}`,
            `point3f[] positions = ${usdTupleArray(positions, 3)}`,
            `quath[] orientations = ${usdTupleArray(quaternions, 4)}`,
            `quatf[] orientationsf = ${usdTupleArray(quaternions, 4)}`,
            `float3[] scales = ${usdTupleArray(scales, 3)}`,
          ],
        ),
      );
    }
    return lines;
  }

  prototypeLines(): string[] {
    return this.protoBlocks.length === 0
      ? []
      : primBlock('Scope', 'Prototypes', [], ['token visibility = "invisible"', ...this.protoBlocks.flat()]);
  }
}

/** The open run of ungrouped lines at the end of `slots` (a new one after a group slot). */
function ungrouped(slots: Array<readonly string[] | { readonly group: string }>): string[] {
  const last = slots[slots.length - 1];
  if (Array.isArray(last)) return last as string[];
  const run: string[] = [];
  slots.push(run);
  return run;
}

const appendLines = (target: string[], lines: readonly string[]): void => {
  for (const line of lines) target.push(line);
};

/** The `/Root` prim of `ids` (entities of `doc` in the given order); `includeArrays` adds the document's instance arrays. */
export function writeUsdScene(doc: CadDocument, ids: readonly string[], includeArrays: boolean, materials: UsdMaterials): UsdScene {
  const writer = new SceneWriter(doc, materials);
  const owners = groupOwners(doc);
  const rootNames = new NameScope();
  rootNames.take('Prototypes');
  rootNames.take('Materials');
  const slots: Array<readonly string[] | { readonly group: string }> = [];
  const groups = new Map<string, { names: NameScope; lines: string[]; name: string }>();
  for (const id of ids) {
    const entity = doc.entities[id];
    if (entity === undefined) continue;
    const owner = owners.get(id);
    const label = entity.name ?? entity.id;
    let target: { names: NameScope; lines: string[] } | undefined;
    if (owner !== undefined) {
      let group = groups.get(owner.id);
      if (group === undefined) {
        group = { names: new NameScope(), lines: [], name: rootNames.take(owner.name) };
        groups.set(owner.id, group);
        slots.push({ group: owner.id });
      }
      target = group;
    }
    const lines = writer.entity(target === undefined ? rootNames.take(label) : target.names.take(label), entity, 0, true);
    if (lines === null) writer.counts.skipped++;
    else {
      writer.counts.entities++;
      appendLines(target === undefined ? ungrouped(slots) : target.lines, lines);
    }
  }
  const children: string[] = [];
  for (const slot of slots) {
    if (Array.isArray(slot)) appendLines(children, slot);
    else {
      const group = groups.get((slot as { group: string }).group);
      if (group !== undefined && group.lines.length > 0) appendLines(children, primBlock('Xform', group.name, [], group.lines));
    }
  }
  if (includeArrays) appendLines(children, writer.arrays(rootNames));
  appendLines(children, writer.prototypeLines());
  const materialLines = materials.lines();
  if (materialLines.length > 0) appendLines(children, primBlock('Scope', 'Materials', [], materialLines));
  return { lines: primBlock('Xform', 'Root', [], children), counts: writer.counts, materials };
}

export const MATERIALS_PATH = MATERIALS;
