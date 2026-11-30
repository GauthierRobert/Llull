/** Creates what an exchange import planned (glTF, USD): components, bodies, instances, lights / cameras, groups, appearances, textures; one result for both readers. */

import type { Appearance } from '../../model/appearance';
import { type CadDocument, type Component, DEFAULT_LAYER_ID, type Entity, type EntityGroup } from '../../model/types';
import type { InstanceArray } from '../../model/instanceArray';
import type { CommandResult } from '../types';
import { nextId } from '../../lib/id';
import { changed } from '../noop';
import { newEntity } from '../entity/newEntity';
import { withEntities } from '../entity/entityOps';
import { instanceEntity } from '../assembly/assemblies';
import type { StoredTextures } from './exchangeTextures';
import type { MaterialSpec, MaterialWarning, PlannedBody, PlannedComponent, ScenePlan } from './importPlan';
import { packedInstanceArray } from '../instanceArray/packedArray';
import { cameraEntity, lightEntity } from './sceneObjects';

/** `appearance` of every material spec (texture placeholders resolved to document texture ids; a texture that was not stored is dropped). */
function resolveAppearances(materials: readonly MaterialSpec[], stored: StoredTextures): Array<Appearance | undefined> {
  return materials.map((spec) => {
    const out: Record<string, unknown> = {};
    for (const [channel, value] of Object.entries(spec.appearance)) {
      if (typeof value !== 'object' || value === null || !('texture' in value)) {
        out[channel] = value;
        continue;
      }
      const { texture, ...rest } = value as { texture: string; value?: unknown; channel?: unknown; normalScale?: unknown };
      const id = stored.ids.get(texture);
      if (id !== undefined) out[channel] = { ...value, texture: id };
      else if (rest.value !== undefined) {
        const { channel: _channel, ...plain } = rest;
        void _channel;
        out[channel] = plain;
      }
    }
    if (out['emission'] === undefined) delete out['emissionStrength'];
    if (out['coat'] === undefined) delete out['coatRoughness'];
    return Object.keys(out).length === 0 ? undefined : (out as Appearance);
  });
}

const meshOf = (id: string, body: PlannedBody, appearances: ReadonlyArray<Appearance | undefined>): Entity => {
  const appearance = body.material === null ? undefined : appearances[body.material];
  const entity = newEntity(
    'mesh',
    id,
    {
      mesh: {
        positions: body.positions,
        indices: body.indices,
        ...(body.uvs !== undefined ? { uvs: body.uvs } : {}),
        ...(body.normals !== undefined ? { normals: body.normals } : {}),
      },
    },
    [0, 0, 0],
    body.color,
    { name: body.name },
  );
  return appearance === undefined ? entity : { ...entity, appearance };
};

/** The warnings without repeats (the same texture can be reported once per channel that uses it). */
function uniqueWarnings(all: readonly MaterialWarning[]): MaterialWarning[] {
  const seen = new Set<string>();
  return all.filter((warning) => {
    const key = `${warning.code}|${warning.message}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** The group entity-id lists of the plan (children's entities stay inside their parent's). */
function groupsOf(plan: ScenePlan, placementIds: readonly string[]): EntityGroup[] {
  return plan.groups.map((group) => ({ id: nextId('group'), name: group.name, memberIds: placementIds.slice(group.from, group.to) }));
}

/** The document with the plan's components, bodies, instances, scene objects and groups created in scene order. */
export function buildImport(doc: CadDocument, plan: ScenePlan, stored: StoredTextures, label: string, skippedCode: string): CommandResult {
  const appearances = resolveAppearances(plan.materials, stored);
  const components: Record<string, Component> = { ...doc.components };
  const ids = new Map<PlannedComponent, string>();
  for (const planned of plan.components) {
    const id = nextId('comp');
    const entities = planned.bodies.map((body) => meshOf(nextId('mesh'), body, appearances));
    ids.set(planned, id);
    components[id] = {
      id,
      name: planned.name,
      entities: Object.fromEntries(entities.map((e) => [e.id, e])),
      order: entities.map((e) => e.id),
    };
  }
  const created: Entity[] = plan.placements.map((placement) =>
    placement.kind === 'body'
      ? meshOf(nextId('mesh'), placement.body, appearances)
      : instanceEntity(nextId('instance'), ids.get(placement.component) ?? '', placement.position, placement.rotation, placement.scale),
  );
  const placementIds = created.map((entity) => entity.id);
  const warnings = uniqueWarnings([...plan.warnings, ...stored.warnings]);
  let lights = 0;
  let cameras = 0;
  for (const object of plan.objects) {
    const entity =
      object.kind === 'light'
        ? lightEntity(nextId('light'), object.fields, object.position, object.rotation, object.name)
        : cameraEntity(nextId('camera'), object.fields, object.position, object.rotation, object.name);
    if (entity === null) warnings.push({ code: skippedCode, message: `a ${object.kind} has invalid values and was skipped` });
    else {
      created.push(entity);
      if (object.kind === 'light') lights++;
      else cameras++;
    }
  }
  const groups = groupsOf(plan, placementIds);
  const arrays: Record<string, InstanceArray> = {};
  for (const planned of plan.arrays ?? []) {
    const array = packedInstanceArray({
      name: planned.name,
      componentId: ids.get(planned.component) ?? '',
      layerId: DEFAULT_LAYER_ID,
      color: planned.component.bodies[0]?.color ?? '#9aa5b1',
      scale: planned.scale,
      table: planned.table,
    });
    arrays[array.id] = array;
  }
  const arrayList = Object.values(arrays);
  const arrayMembers = arrayList.reduce((sum, array) => sum + array.count, 0);
  const bodyCount = plan.placements.filter((placement) => placement.kind === 'body').length;
  const instanceCount = plan.placements.length - bodyCount;
  const skipped = plan.skippedPrimitives + plan.skippedInstances;
  const withGroups: CadDocument = {
    ...withEntities(doc, created),
    components,
    ...(arrayList.length > 0 ? { instanceArrays: { ...doc.instanceArrays, ...arrays } } : {}),
    ...(stored.appearance !== undefined ? { appearance: stored.appearance } : {}),
    groups: { ...doc.groups, ...Object.fromEntries(groups.map((group) => [group.id, group])) },
  };
  const textureCount = stored.ids.size;
  const extras = [
    groups.length > 0 ? `${groups.length} group(s)` : '',
    textureCount > 0 ? `${textureCount} texture(s)` : '',
    lights + cameras > 0 ? `${lights} light(s), ${cameras} camera(s)` : '',
  ].filter((part) => part !== '');
  const result = changed(
    withGroups,
    `Imported ${label}: ${bodyCount} mesh entit${bodyCount === 1 ? 'y' : 'ies'}, ${instanceCount} instance${instanceCount === 1 ? '' : 's'} of ` +
      `${plan.components.length} component${plan.components.length === 1 ? '' : 's'} (${plan.triangleCount} triangles)` +
      `${arrayList.length > 0 ? `, ${arrayList.length} instance array(s) of ${arrayMembers} member(s) (${arrayList.map((a) => a.id).join(', ')})` : ''}` +
      `${extras.length > 0 ? `, ${extras.join(', ')}` : ''}` +
      `${skipped > 0 ? `; skipped ${plan.skippedPrimitives} non-triangle primitive(s) and ${plan.skippedInstances} zero-scale instance(s)` : ''}.` +
      warnings.map((w) => ` Warning ${w.code}: ${w.message}.`).join(''),
    [...created.map((entity) => entity.id), ...groups.map((group) => group.id)],
  );
  const usedAppearances = new Set(
    [
      ...plan.placements.flatMap((p) => (p.kind === 'body' ? [p.body.material] : p.component.bodies.map((b) => b.material))),
      ...(plan.arrays ?? []).flatMap((a) => a.component.bodies.map((b) => b.material)),
    ].filter((m) => m !== null),
  );
  return {
    ...result,
    data: {
      meshEntities: bodyCount,
      instances: instanceCount,
      components: plan.components.length,
      triangles: plan.triangleCount,
      skippedPrimitives: plan.skippedPrimitives,
      skippedInstances: plan.skippedInstances,
      ...(arrayList.length > 0 ? { instanceArrays: arrayList.map((a) => a.id), arrayInstances: arrayMembers } : {}),
      ...(groups.length > 0 ? { groups: groups.length } : {}),
      ...(usedAppearances.size > 0 ? { appearances: usedAppearances.size } : {}),
      ...(textureCount > 0 ? { textures: textureCount } : {}),
      ...(lights > 0 ? { lights } : {}),
      ...(cameras > 0 ? { cameras } : {}),
      ...(warnings.length > 0 ? { warnings } : {}),
    },
  };
}
