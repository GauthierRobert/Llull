/** Copy behaviour of equipment (all templates): the element with its nozzles, service ports, foundation, placement constraint and plant object; mirrored equipment is re-expressed in a right-handed frame and proved by its ports. */

import type { CadDocument } from '@core/model/types';
import type { BuildingModel, EquipmentElement } from '@aec/building/types';
import { nextId } from '@lib/id';
import { sha256Hex } from '@lib/sha256';
import { commitBuilding } from '../../../building/evaluate/evaluateElements';
import { elementsOf, getBuilding, nextElementId, withElement } from '../../../building/model';
import { equipmentPorts } from '../../../plant/equipment/geometry/ports';
import { getPlantData, own as ownEntry, targetKey, withPlantData, type PlantObject } from '../../../plant/data/model';
import { expectedTag } from '../../../plant/data/objectTag';
import { objectRegistry } from '../../../plant/data/registry';
import { getFoundations, withFoundations } from '../../foundations/model';
import { getPlacement, withPlacement, type PlacementConstraint } from '../../placement/model';
import { getServicePorts, withServicePorts, type ServicePort } from '../../ports/model';
import { own, ownValues } from '../../shared/own';
import { chooseTag, bumpTag } from '../naming';
import { keyOf, type CopyBehaviour, type CopySession, type LinkSupport, type MirrorChoice, type ObjectKey } from '../registry';
import { distance3, flipLocal, type Flip } from '../transform';
import { flipPlan, flipPlant } from './equipmentFrame';
import { foundationNodeId, nozzleNodeId } from '../../relationships/providers/equipment';

const TOL = 1e-4;

/** The equipment tagged or identified by `reference`. */
const findAll = (doc: CadDocument, reference: string): EquipmentElement[] =>
  elementsOf(getBuilding(doc), 'equipment').filter((element) => element.id === reference || element.mark === reference);

/** Level of the copy: the same level, or the one whose elevation is shifted by the vertical offset. */
function levelFor(building: BuildingModel, element: EquipmentElement, dz: number): string | undefined {
  if (Math.abs(dz) <= TOL) return element.levelId;
  const base = building.levels[element.levelId]?.elevation;
  if (base === undefined) return undefined;
  return building.levelOrder.find((id) => Math.abs((building.levels[id]?.elevation ?? Number.NaN) - (base + dz)) <= TOL);
}

interface Built {
  readonly element: EquipmentElement;
  readonly flip: Flip | null;
}

/** The reasons first: whether this equipment is mirrored, rotated or copied under the transform, and the copy element (without id and mark), or why it is not mirrorable. */
function frameOf(session: CopySession, element: EquipmentElement, choice: MirrorChoice): Built | { readonly reason: string } {
  const t = session.transform;
  if (t.kind === 'copy') {
    const image = t.frame(element.location, element.angle);
    return image === null ? { reason: 'no frame' } : { element: { ...element, location: image.location, angle: image.angle }, flip: null };
  }
  if (choice === 'copy' || choice === 'rotate') {
    const moved = t.point([element.location[0], element.location[1], 0]);
    if (choice === 'copy') return { element: { ...element, location: [moved[0], moved[1]] }, flip: null };
    const axis = t.direction([Math.cos(element.angle), Math.sin(element.angle), 0]);
    return { element: { ...element, location: [moved[0], moved[1]], angle: Math.atan2(axis[1], axis[0]) }, flip: null };
  }
  const plan = flipPlan(element.plant?.template ?? { kind: 'block' });
  if (plan.reason !== undefined) return { reason: plan.reason };
  const image = t.frame(element.location, element.angle, plan.flip);
  if (image === null) return { reason: 'the mirror plane is not vertical (equipment stands on its level)' };
  const flipped = image.flip === null ? undefined : flipPlant(element, image.flip);
  return {
    element: { ...element, location: image.location, angle: image.angle, ...(flipped === undefined ? {} : { plant: flipped }) },
    flip: image.flip,
  };
}

/** Whether the mirrored element's nozzle ports are the reflections of the source ports (proof that the flip is right for this template). */
function portsReflected(session: CopySession, source: EquipmentElement, built: EquipmentElement): string | undefined {
  const sourcePorts = equipmentPorts(getBuilding(session.source), source);
  // ports need the level only: a building without elements keeps the probe constant-time
  const building = { ...getBuilding(session.doc), elements: {}, elementOrder: [] };
  const probe = equipmentPorts(building, { ...built, id: 'copy-probe' });
  for (const port of sourcePorts) {
    const image = probe.find((candidate) => candidate.mark === port.mark);
    if (image === undefined) return `nozzle ${port.mark} has no port on the mirrored body`;
    const expectedPosition = session.transform.point(port.position);
    const expectedDirection = session.transform.direction(port.direction);
    if (distance3(image.position, expectedPosition) > TOL || distance3(image.direction, expectedDirection) > TOL)
      return `nozzle ${port.mark} does not reflect (this template's nozzle placement is not symmetric)`;
  }
  return undefined;
}

function plantObjectOf(doc: CadDocument, elementId: string): PlantObject | undefined {
  const data = getPlantData(doc);
  const id = objectRegistry(data).byTarget.get(targetKey({ kind: 'buildingElement', id: elementId }) as string);
  return id === undefined ? undefined : ownEntry(data.objects, id);
}

/** The plant object of the source element duplicated for the copy (same class, hierarchy, values; tag = the new mark). */
function withPlantObject(session: CopySession, from: EquipmentElement, to: EquipmentElement): void {
  const object = plantObjectOf(session.source, from.id);
  if (object === undefined) return;
  const data = getPlantData(session.doc);
  const copy: PlantObject = { ...object, id: nextId('plantobj'), target: { kind: 'buildingElement', id: to.id }, tag: to.mark };
  const next = withPlantData(session.doc, {
    ...data,
    objects: { ...data.objects, [copy.id]: copy },
    objectOrder: [...data.objectOrder, copy.id],
  });
  const drift = expectedTag(getPlantData(next), copy);
  if (!drift.ok || drift.tag !== copy.tag)
    session.warnings.push(
      `${to.mark}: its plant object ${copy.id} keeps class ${copy.className} but the tag does not follow the class format (check_plant_data); give a tagMap that does`,
    );
  session.doc = next;
}

/** Service ports of the source copied onto the copy: stored in the equipment frame, flipped along the same axis. */
function withServicePortsOf(session: CopySession, from: EquipmentElement, to: EquipmentElement, flip: Flip | null): void {
  const slice = getServicePorts(session.source);
  const records = ownValues(slice.ports, slice.order).filter((port) => port.equipmentId === from.id);
  if (records.length === 0) return;
  const current = getServicePorts(session.doc);
  const added: ServicePort[] = records.map((port) => ({
    ...port,
    id: nextId('sport'),
    equipmentId: to.id,
    position: flipLocal(port.position, flip),
    direction: flipLocal(port.direction, flip),
    ...(port.boltHoles === undefined
      ? {}
      : { boltHoles: port.boltHoles.map(([x, y]) => (flip === 'x' ? [-x, y] : flip === 'y' ? [x, -y] : [x, y]) as [number, number]) }),
  }));
  session.doc = withServicePorts(session.doc, {
    ...current,
    ports: { ...current.ports, ...Object.fromEntries(added.map((port) => [port.id, port])) },
    order: [...current.order, ...added.map((port) => port.id)],
  });
}

/** Foundation of the copied equipment (re-derived from the copy's body). */
function withFoundation(session: CopySession, from: EquipmentElement, to: EquipmentElement): void {
  const foundation = own(getFoundations(session.source).foundations, from.id);
  if (foundation !== undefined) {
    const slice = getFoundations(session.doc);
    session.doc = withFoundations(session.doc, {
      ...slice,
      foundations: { ...slice.foundations, [to.id]: { ...foundation, id: to.id } },
      foundationOrder: [...slice.foundationOrder, to.id],
    });
  }
}

/** Placement constraint of the copied equipment (kept only when its reference was copied too; runs after every behaviour, so a copied member is mapped). */
function withConstraint(session: CopySession, from: EquipmentElement, to: EquipmentElement): void {
  const constraint = own(getPlacement(session.source).constraints, from.id);
  if (constraint === undefined) return;
  const reference = constraint.reference;
  const mapped =
    reference.kind === 'equipment' || reference.kind === 'port'
      ? session.mapped.get(reference.equipmentId)
      : reference.kind === 'member'
        ? session.mapped.get(reference.memberId)
        : undefined;
  if (mapped === undefined) {
    session.warnings.push(
      `${to.mark}: the placement constraint of ${from.mark} refers to something outside the set and was not copied (the copy would snap back to its place)`,
    );
    return;
  }
  const retargeted: PlacementConstraint['reference'] =
    reference.kind === 'equipment'
      ? { kind: 'equipment', equipmentId: mapped }
      : reference.kind === 'port'
        ? { ...reference, equipmentId: mapped }
        : reference.kind === 'member'
          ? { ...reference, memberId: mapped }
          : reference;
  const offset = session.transform.direction([constraint.offsetMm[0], constraint.offsetMm[1], 0]);
  const slice = getPlacement(session.doc);
  session.doc = withPlacement(session.doc, {
    ...slice,
    constraints: { ...slice.constraints, [to.id]: { ...constraint, id: to.id, reference: retargeted, offsetMm: [offset[0], offset[1]] } },
    constraintOrder: [...slice.constraintOrder, to.id],
  });
}

function copyAll(session: CopySession, ids: readonly string[]): string | undefined {
  const sourceBuilding = getBuilding(session.source);
  const pairs: Array<{ from: EquipmentElement; to: EquipmentElement; flip: Flip | null }> = [];
  // every copy joins one working building that is committed (and its bodies derived) once; the marks in use are one set
  let building = getBuilding(session.doc);
  const marks = new Set(elementsOf(building, 'equipment').map((element) => element.mark));
  for (const id of ids) {
    const from = own(sourceBuilding.elements, id);
    if (from?.category !== 'equipment') continue;
    const choice: MirrorChoice = own(session.request.behaviours, from.id) ?? own(session.request.behaviours, from.mark) ?? 'mirror';
    if (choice === 'skip') {
      session.skipped.push({ object: from.mark, kind: 'equipment', reason: 'behaviour skip' });
      continue;
    }
    const levelId = levelFor(building, from, session.transform.dz);
    if (levelId === undefined) {
      session.skipped.push({
        object: from.mark,
        kind: 'equipment',
        reason: 'no level at the shifted elevation (equipment stands on a level)',
      });
      continue;
    }
    let built: Built | { readonly reason: string } = frameOf(session, from, choice);
    if (session.transform.kind === 'mirror' && choice !== 'mirror') session.detached.add(from.id);
    if (session.transform.kind === 'mirror' && choice === 'mirror') {
      if ('element' in built && built.flip !== null) {
        const problem = portsReflected(session, from, built.element);
        if (problem !== undefined) built = { reason: problem };
      }
      if ('reason' in built) {
        const fallback = session.request.fallback;
        session.notMirrored.push({
          object: from.mark,
          kind: 'equipment',
          reason: built.reason,
          handled: fallback === 'rotate' ? 'rotated' : fallback === 'copy' ? 'copied' : 'skipped',
        });
        if (fallback === 'skip') continue;
        session.detached.add(from.id);
        built = frameOf(session, from, fallback);
      }
    }
    if ('reason' in built) {
      session.skipped.push({ object: from.mark, kind: 'equipment', reason: built.reason });
      continue;
    }
    const tag = chooseTag(
      session,
      'equipment',
      from.mark,
      {},
      (candidate) => marks.has(candidate),
      (taken) => bumpTag(from.mark, taken),
    );
    if ('problem' in tag) return tag.problem;
    if (tag.tag === '' || /[:\s]/.test(tag.tag))
      return `tag "${tag.tag}" of the copy of ${from.mark} must not be empty nor contain whitespace or ':'`;
    if (tag.note !== undefined) session.warnings.push(tag.note);
    const element: EquipmentElement = { ...built.element, id: nextElementId(building, 'equipment'), mark: tag.tag, entityIds: [], levelId };
    building = withElement(building, element);
    marks.add(tag.tag);
    session.mapped.set(from.id, element.id);
    session.flips.set(element.id, built.flip);
    session.usedTags.add(tag.tag);
    session.newTags.push(tag.tag);
    session.created.push({ kind: 'equipment', from: from.id, id: element.id, tag: tag.tag });
    pairs.push({ from, to: element, flip: built.flip });
  }
  if (pairs.length > 0)
    session.doc = commitBuilding(
      session.doc,
      building,
      pairs.map((pair) => pair.to.id),
      '',
    ).document;
  for (const { from, to, flip } of pairs) {
    withServicePortsOf(session, from, to, flip);
    withPlantObject(session, from, to);
  }
  // skid children and constraints refer to other copies: after every element exists
  for (const { from, to } of pairs) {
    withFoundation(session, from, to);
    remapSkid(session, to);
  }
  return undefined;
}

/** A skid names the equipment it carries: its copy carries the copies. */
function remapSkid(session: CopySession, element: EquipmentElement): void {
  const template = element.plant?.template;
  if (template?.kind !== 'assembly' || template.type !== 'skid' || template.children === undefined) return;
  const building = getBuilding(session.doc);
  const current = own(building.elements, element.id);
  if (current?.category !== 'equipment' || current.plant === undefined) return;
  const sourceBuilding = getBuilding(session.source);
  const children = template.children.flatMap((child) => {
    const id = own(sourceBuilding.elements, child)?.id ?? findAll(session.source, child)[0]?.id;
    const copy = id === undefined ? undefined : session.mapped.get(id);
    return copy === undefined ? [] : [copy];
  });
  const updated: EquipmentElement = { ...current, plant: { ...current.plant, template: { ...template, children } } };
  session.doc = commitBuilding(session.doc, withElement(building, updated), [element.id], '').document;
}

const equipmentAt = (doc: CadDocument, id: string): EquipmentElement | undefined => {
  const element = own(getBuilding(doc).elements, id);
  return element?.category === 'equipment' ? element : undefined;
};

/** Hash of what a replica takes from its source: body, clearance, weight, plant data. */
const signatureOf = (source: EquipmentElement): string =>
  sha256Hex(
    JSON.stringify({
      size: source.size,
      shape: source.shape ?? null,
      clearance: source.clearance,
      weight: source.weight,
      plant: source.plant ?? null,
    }),
  );

const equipmentLink: LinkSupport = {
  exists: (doc, id) => equipmentAt(doc, id) !== undefined,
  signature: (doc, id) => {
    const source = equipmentAt(doc, id);
    return source === undefined ? undefined : signatureOf(source);
  },
  resync(doc, sourceId, replicaId, _transform, flip) {
    const source = equipmentAt(doc, sourceId);
    const replica = equipmentAt(doc, replicaId);
    if (source === undefined || replica === undefined) return doc;
    const flipped = flip === null ? source.plant : flipPlant(source, flip);
    // a skid replica carries its own replicas, not the source's children
    const own_ = replica.plant?.template;
    const plant =
      flipped?.template.kind === 'assembly' && flipped.template.type === 'skid' && own_?.kind === 'assembly'
        ? { ...flipped, template: { ...flipped.template, ...(own_.children === undefined ? {} : { children: own_.children }) } }
        : flipped;
    const { plant: _plant, shape: _shape, ...rest } = replica;
    void _plant;
    void _shape;
    const synced: EquipmentElement = {
      ...rest,
      size: source.size,
      clearance: source.clearance,
      weight: source.weight,
      ...(source.shape === undefined ? {} : { shape: source.shape }),
      ...(plant === undefined ? {} : { plant }),
    };
    return commitBuilding(doc, withElement(getBuilding(doc), synced), [replicaId], '').document;
  },
};

export const equipmentCopy: CopyBehaviour = {
  link: equipmentLink,
  kind: 'equipment',
  order: 10,
  roots: (doc) => elementsOf(getBuilding(doc), 'equipment').map((element) => keyOf('equipment', element.id)),
  claim: (doc, reference) => findAll(doc, reference).map((element) => keyOf('equipment', element.id)),
  expand(doc, set): ObjectKey[] {
    const out: ObjectKey[] = [];
    const building = getBuilding(doc);
    for (const key of set) {
      if (!key.startsWith('equipment:')) continue;
      const element = own(building.elements, key.slice('equipment:'.length));
      const template = element?.category === 'equipment' ? element.plant?.template : undefined;
      if (template?.kind === 'assembly' && template.type === 'skid')
        for (const child of template.children ?? []) {
          const id = own(building.elements, child)?.id ?? findAll(doc, child)[0]?.id;
          if (id !== undefined) out.push(keyOf('equipment', id));
        }
    }
    return out;
  },
  nodeIds(doc, id) {
    const element = own(getBuilding(doc).elements, id);
    if (element?.category !== 'equipment') return [id];
    const ports = getServicePorts(doc);
    return [
      id,
      ...(element.plant?.nozzles ?? []).map((nozzle) => nozzleNodeId(id, nozzle.mark)),
      ...ownValues(ports.ports, ports.order)
        .filter((port) => port.equipmentId === id)
        .map((port) => port.id),
      foundationNodeId(id),
    ];
  },
  tagOf: (doc, id) => {
    const element = own(getBuilding(doc).elements, id);
    return element?.category === 'equipment' ? element.mark : undefined;
  },
  copy: copyAll,
  finish(session) {
    const building = getBuilding(session.doc);
    for (const item of session.created) {
      if (item.kind !== 'equipment') continue;
      const from = own(getBuilding(session.source).elements, item.from);
      const to = own(building.elements, item.id);
      if (from?.category === 'equipment' && to?.category === 'equipment') withConstraint(session, from, to);
    }
    return undefined;
  },
};
