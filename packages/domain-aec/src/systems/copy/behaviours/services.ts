/**
 * Copy behaviours of building services: HVAC duct runs (with their components and air terminals) and electrical containment runs (with their tiers and the cables routed
 * only over copied runs). Legs are transformed as directions (a compass leg stays a compass leg when the image is axis-aligned); ends on equipment service ports are
 * re-targeted to the copied equipment's ports, an end whose equipment was not copied is left open; entities are derived from the copy like any route.
 */

import type { Vec3 } from '@core/model/vectors';
import { nextId } from '@lib/id';
import { getBuilding } from '../../../building/model';
import { getElectrical, withElectrical, type Cable, type CableEnd, type ContainmentRun } from '../../electrical/model';
import { withRunEntities } from '../../electrical/route/derive';
import { getHvac, withHvac, type AirTerminal, type DuctLeg, type DuctRun, type DuctStart, type HvacComponent } from '../../hvac/model';
import { withDuctsEntities } from '../../hvac/route/derive';
import { getServicePorts, resolveServicePort } from '../../ports/model';
import { own, ownValues } from '../../shared/own';
import { directionLabel, legVector } from '../../shared/linearRoute';
import { chooseTag, bumpTag } from '../naming';
import { keyOf, type CopyBehaviour, type CopySession, type ObjectKey } from '../registry';

const vec = (session: CopySession, v: Vec3): Vec3 => session.transform.point(v);

/** A leg direction through the transform, as a compass name when the image is one. */
const legOf = <Leg extends { direction: unknown; length: number }>(
  session: CopySession,
  leg: Leg & { direction: Parameters<typeof legVector>[0] },
): Leg => ({ ...leg, direction: directionLabel(session.transform.direction(legVector(leg.direction))) }) as unknown as Leg;

const isEquipmentIn = (set: ReadonlySet<ObjectKey>, id: string | undefined): boolean => id !== undefined && set.has(keyOf('equipment', id));

/** The public port id `<mark>:<port mark>` of the copy of public port `portId` (an equipment service port), or undefined when its equipment was not copied. */
function copiedPublicPort(session: CopySession, portId: string): string | undefined {
  const port = resolveServicePort(session.source, portId);
  const copy = port === null ? undefined : session.mapped.get(port.equipmentId);
  const element = copy === undefined ? undefined : getBuilding(session.doc).elements[copy];
  return port === null || element === undefined ? undefined : `${element.mark}:${port.mark}`;
}

/** The record id of the service port of the copy that stands for source record `recordId`, or undefined. */
function copiedPortRecord(session: CopySession, recordId: string): string | undefined {
  const source = own(getServicePorts(session.source).ports, recordId);
  const copy = source === undefined ? undefined : session.mapped.get(source.equipmentId);
  if (source === undefined || copy === undefined) return undefined;
  const slice = getServicePorts(session.doc);
  return ownValues(slice.ports, slice.order).find((port) => port.equipmentId === copy && port.mark === source.mark)?.id;
}

function copyDucts(session: CopySession, ids: readonly string[]): string | undefined {
  const source = getHvac(session.source);
  const runs = source.runOrder.filter((id) => ids.includes(id)).flatMap((id) => own(source.runs, id) ?? []);
  for (const run of runs) session.mapped.set(run.id, nextId('duct'));
  const built: DuctRun[] = runs.map((run) => {
    const id = session.mapped.get(run.id) as string;
    let from: DuctStart = { kind: 'point' };
    if (run.from.kind === 'port') {
      const port = copiedPublicPort(session, run.from.portId);
      if (port === undefined)
        session.warnings.push(`duct ${run.id}: its start port belongs to equipment that was not copied; the start is left open`);
      else from = { kind: 'port', portId: port };
    } else if (run.from.kind === 'run') {
      const parent = session.mapped.get(run.from.runId);
      if (parent === undefined) session.warnings.push(`duct ${run.id}: the run it branches from was not copied; the start is left open`);
      else from = { kind: 'run', runId: parent, atMm: run.from.atMm };
    }
    const to = run.toPortId === undefined ? undefined : copiedPublicPort(session, run.toPortId);
    if (run.toPortId !== undefined && to === undefined)
      session.warnings.push(`duct ${run.id}: its end port belongs to equipment that was not copied; the end is left open`);
    const { broken: _broken, toPortId: _to, ...rest } = run;
    void _broken;
    void _to;
    return {
      ...rest,
      id,
      entityIds: [],
      start: vec(session, run.start),
      from,
      legs: run.legs.map((leg): DuctLeg => legOf<DuctLeg>(session, leg)),
      ...(to === undefined ? {} : { toPortId: to }),
    };
  });
  const components: Array<{ from: string; copy: HvacComponent }> = source.componentOrder.flatMap((id) => {
    const component = own(source.components, id);
    const runId = component === undefined ? undefined : session.mapped.get(component.runId);
    return component === undefined || runId === undefined ? [] : [{ from: id, copy: { ...component, id: nextId('hcomp'), runId } }];
  });
  // a terminal's space is retargeted in `finish` (spaces are copied after ducts)
  const terminals: Array<{ from: string; copy: AirTerminal }> = source.terminalOrder.flatMap((id) => {
    const terminal = own(source.terminals, id);
    const runId = terminal === undefined ? undefined : session.mapped.get(terminal.runId);
    if (terminal === undefined || runId === undefined) return [];
    const { spaceId: _space, ...rest } = terminal;
    void _space;
    return [{ from: id, copy: { ...rest, id: nextId('aterm'), runId } }];
  });
  const current = getHvac(session.doc);
  session.doc = withDuctsEntities(
    withHvac(session.doc, {
      ...current,
      runs: { ...current.runs, ...Object.fromEntries(built.map((run) => [run.id, run])) },
      runOrder: [...current.runOrder, ...built.map((run) => run.id)],
      components: { ...current.components, ...Object.fromEntries(components.map((item) => [item.copy.id, item.copy])) },
      componentOrder: [...current.componentOrder, ...components.map((item) => item.copy.id)],
      terminals: { ...current.terminals, ...Object.fromEntries(terminals.map((item) => [item.copy.id, item.copy])) },
      terminalOrder: [...current.terminalOrder, ...terminals.map((item) => item.copy.id)],
    }),
    built.map((run) => run.id),
  );
  for (const run of runs) session.created.push({ kind: 'ductRun', from: run.id, id: session.mapped.get(run.id) as string });
  for (const item of components) {
    session.mapped.set(item.from, item.copy.id);
    session.created.push({ kind: 'ductComponent', from: item.from, id: item.copy.id });
  }
  for (const item of terminals) {
    session.mapped.set(item.from, item.copy.id);
    session.created.push({ kind: 'airTerminal', from: item.from, id: item.copy.id });
  }
  return undefined;
}

export const ductCopy: CopyBehaviour = {
  kind: 'ductRun',
  order: 45,
  roots: (doc) => getHvac(doc).runOrder.map((id) => keyOf('ductRun', id)),
  claim: (doc, reference) => (own(getHvac(doc).runs, reference) === undefined ? [] : [keyOf('ductRun', reference)]),
  expand(doc, set): ObjectKey[] {
    const hvac = getHvac(doc);
    return ownValues(hvac.runs, hvac.runOrder)
      .filter((run) => {
        if (set.has(keyOf('ductRun', run.id))) return false;
        const ends: boolean[] = [];
        if (run.from.kind === 'port') ends.push(isEquipmentIn(set, resolveServicePort(doc, run.from.portId)?.equipmentId));
        else if (run.from.kind === 'run') ends.push(set.has(keyOf('ductRun', run.from.runId)));
        if (run.toPortId !== undefined) ends.push(isEquipmentIn(set, resolveServicePort(doc, run.toPortId)?.equipmentId));
        return ends.length > 0 && ends.every(Boolean);
      })
      .map((run) => keyOf('ductRun', run.id));
  },
  nodeIds(doc, id) {
    const hvac = getHvac(doc);
    return [
      id,
      ...ownValues(hvac.components, hvac.componentOrder)
        .filter((item) => item.runId === id)
        .map((item) => item.id),
      ...ownValues(hvac.terminals, hvac.terminalOrder)
        .filter((item) => item.runId === id)
        .map((item) => item.id),
    ];
  },
  copy: copyDucts,
  finish(session) {
    if (!session.created.some((item) => item.kind === 'airTerminal')) return undefined;
    const source = getHvac(session.source);
    const current = getHvac(session.doc);
    const terminals = { ...current.terminals };
    for (const item of session.created) {
      if (item.kind !== 'airTerminal') continue;
      const spaceId = own(source.terminals, item.from)?.spaceId;
      const copy = own(terminals, item.id);
      if (spaceId === undefined || copy === undefined) continue;
      const space = session.mapped.get(spaceId);
      if (space === undefined) session.warnings.push(`terminal ${item.from}: the space it serves was not copied; the copy serves no space`);
      else terminals[item.id] = { ...copy, spaceId: space };
    }
    session.doc = withHvac(session.doc, { ...current, terminals });
    return undefined;
  },
};

/** Path edge ids are `<runId>/s<leg>/p<partition>`: the run id is the prefix. */
const reEdge = (edge: string, from: string, to: string): string => (edge.startsWith(`${from}/`) ? `${to}${edge.slice(from.length)}` : edge);

function copyContainment(session: CopySession, ids: readonly string[]): string | undefined {
  const source = getElectrical(session.source);
  const runs = source.runOrder.filter((id) => ids.includes(id)).flatMap((id) => own(source.runs, id) ?? []);
  for (const run of runs) session.mapped.set(run.id, nextId('crun'));
  const built: ContainmentRun[] = runs.map((run) => {
    const id = session.mapped.get(run.id) as string;
    const port = (record: string | undefined, label: string): string | undefined => {
      if (record === undefined) return undefined;
      const copy = copiedPortRecord(session, record);
      if (copy === undefined)
        session.warnings.push(`run ${run.id}: its ${label} port belongs to equipment that was not copied; that end is left open`);
      return copy;
    };
    const { broken: _broken, fromPortId, toPortId, tierOf, ...rest } = run;
    void _broken;
    const from = port(fromPortId, 'start');
    const to = port(toPortId, 'end');
    const tier = tierOf === undefined ? undefined : session.mapped.get(tierOf);
    return {
      ...rest,
      id,
      entityIds: [],
      start: vec(session, run.start),
      legs: run.legs.map((leg) => legOf<ContainmentRun['legs'][number]>(session, leg)),
      ...(from === undefined ? {} : { fromPortId: from }),
      ...(to === undefined ? {} : { toPortId: to }),
      ...(tier === undefined ? {} : { tierOf: tier }),
    };
  });
  const cables: Cable[] = [];
  const paths: Record<string, Electrical['paths'][string]> = {};
  const electrical = getElectrical(session.doc);
  for (const cableId of source.cableOrder) {
    const cable = own(source.cables, cableId);
    const path = own(source.paths, cableId);
    if (cable === undefined || path === undefined || path.runIds.length === 0 || !path.runIds.every((id) => session.mapped.has(id)))
      continue;
    const choice = chooseTag(
      session,
      'cable',
      cable.tag,
      {},
      (tag) => Object.values(electrical.cables).some((other) => other.tag === tag) || cables.some((other) => other.tag === tag),
      (taken) => bumpTag(cable.tag, taken),
    );
    if ('problem' in choice) return choice.problem;
    const end = (value: CableEnd): CableEnd => {
      const equipment = value.equipment === undefined ? undefined : equipmentTagOf(session, value.equipment);
      if (value.equipment !== undefined && equipment === undefined)
        session.warnings.push(`cable ${choice.tag}: its end on ${value.equipment} keeps the equipment tag, that equipment was not copied`);
      return {
        ...(value.equipment === undefined ? {} : { equipment: equipment ?? value.equipment }),
        ...(value.point === undefined ? {} : { point: vec(session, value.point) }),
      };
    };
    const copy: Cable = { ...cable, id: nextId('cable'), tag: choice.tag, from: end(cable.from), to: end(cable.to) };
    cables.push(copy);
    const runIds = path.runIds.map((id) => session.mapped.get(id) as string);
    paths[copy.id] = {
      ...path,
      runIds,
      edgeIds: path.edgeIds.map((edge) => path.runIds.reduce((text, from, index) => reEdge(text, from, runIds[index] as string), edge)),
      points: path.points.map((point) => vec(session, point)),
    };
    session.usedTags.add(copy.tag);
    session.newTags.push(copy.tag);
    session.mapped.set(cable.id, copy.id);
    session.created.push({ kind: 'cable', from: cable.id, id: copy.id, tag: copy.tag });
  }
  session.doc = built.reduce(
    (doc, run) => withRunEntities(doc, run.id),
    withElectrical(session.doc, {
      ...electrical,
      runs: { ...electrical.runs, ...Object.fromEntries(built.map((run) => [run.id, run])) },
      runOrder: [...electrical.runOrder, ...built.map((run) => run.id)],
      cables: { ...electrical.cables, ...Object.fromEntries(cables.map((cable) => [cable.id, cable])) },
      cableOrder: [...electrical.cableOrder, ...cables.map((cable) => cable.id)],
      paths: { ...electrical.paths, ...paths },
    }),
  );
  for (const run of runs) session.created.push({ kind: 'containmentRun', from: run.id, id: session.mapped.get(run.id) as string });
  return undefined;
}

type Electrical = ReturnType<typeof getElectrical>;

/** The mark of the copy of the equipment tagged `tag` in the source, or undefined. */
function equipmentTagOf(session: CopySession, tag: string): string | undefined {
  const source = Object.values(getBuilding(session.source).elements).find(
    (element) => element.category === 'equipment' && element.mark === tag,
  );
  const copy = source === undefined ? undefined : session.mapped.get(source.id);
  return copy === undefined ? undefined : getBuilding(session.doc).elements[copy]?.mark;
}

export const containmentCopy: CopyBehaviour = {
  kind: 'containmentRun',
  order: 46,
  roots: (doc) => getElectrical(doc).runOrder.map((id) => keyOf('containmentRun', id)),
  claim: (doc, reference) => (own(getElectrical(doc).runs, reference) === undefined ? [] : [keyOf('containmentRun', reference)]),
  expand(doc, set): ObjectKey[] {
    const electrical = getElectrical(doc);
    const out: ObjectKey[] = [];
    for (const run of ownValues(electrical.runs, electrical.runOrder)) {
      if (set.has(keyOf('containmentRun', run.id))) {
        if (run.tierOf !== undefined) out.push(keyOf('containmentRun', run.tierOf));
        continue;
      }
      const ends = [run.fromPortId, run.toPortId].flatMap((record) =>
        record === undefined ? [] : [isEquipmentIn(set, own(getServicePorts(doc).ports, record)?.equipmentId)],
      );
      if ((ends.length > 0 && ends.every(Boolean)) || (run.tierOf !== undefined && set.has(keyOf('containmentRun', run.tierOf))))
        out.push(keyOf('containmentRun', run.id));
    }
    return out;
  },
  nodeIds: (_doc, id) => [id],
  copy: copyContainment,
};

/** Cables whose whole path lies on copied runs come along with those runs. */
export const cableCopy: CopyBehaviour = {
  kind: 'cable',
  order: 47,
  claim: (doc, reference) =>
    ownValues(getElectrical(doc).cables, getElectrical(doc).cableOrder)
      .filter((cable) => cable.id === reference || cable.tag === reference)
      .map((cable) => keyOf('cable', cable.id)),
  expand(doc, set): ObjectKey[] {
    const electrical = getElectrical(doc);
    return electrical.cableOrder
      .filter((id) => {
        const path = own(electrical.paths, id);
        return path !== undefined && path.runIds.length > 0 && path.runIds.every((runId) => set.has(keyOf('containmentRun', runId)));
      })
      .map((id) => keyOf('cable', id));
  },
  nodeIds: (_doc, id) => [id],
  tagOf: (doc, id) => own(getElectrical(doc).cables, id)?.tag,
  // the cables are written with the containment runs; one that was asked for but whose runs were not all copied is reported
  copy(session, ids) {
    for (const id of ids)
      if (!session.mapped.has(id)) session.skipped.push({ object: id, kind: 'cable', reason: 'a run on its path was not copied' });
    return undefined;
  },
};
