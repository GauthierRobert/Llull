/** Relationships of steel and concrete: supports (placed, trapezes, legacy) on runs and members, base plates, moment / steel connections, fireproofing on hosts, columns standing on footings. */

import type { CadDocument } from '@core/model/types';
import type { BuildingElement, SteelMemberElement } from '@aec/building/types';
import { elementsOf, getBuilding } from '../../../building/model';
import { getSteelConnections, steelConnectionsOf } from '../../../industrial/connections/assembly/model';
import { fireproofingRecords, getFireproofing } from '../../../plant/structures/fireproofing/model';
import { collectSteelBars } from '../../../industrial/steelDesign/steelMemberBars';
import { getSupports } from '../../supports/model';
import { resolveSupport } from '../../supports/resolve';
import { resolveTrapeze } from '../../supports/resolveTrapeze';
import { ownValues } from '../../shared/own';
import type { RelationEdge, RelationNode, RelationshipProvider } from '../registry';

const MEMBER_LIKE = new Set([
  'member',
  'column',
  'beam',
  'footing',
  'plate',
  'connection',
  'pipeSupport',
  'slab',
  'wall',
  'tray',
  'pipe',
  'grating',
]);

/** Plan point of the foot of a steel column (the lower end), or null. */
function columnFoot(element: BuildingElement): [number, number] | null {
  if (element.category === 'column') return [element.location[0], element.location[1]];
  if (element.category !== 'member' || element.role !== 'column') return null;
  const lower: SteelMemberElement['start'] = element.start[2] <= element.end[2] ? element.start : element.end;
  return [lower[0], lower[1]];
}

function nodes(doc: CadDocument): RelationNode[] {
  const building = getBuilding(doc);
  const out: RelationNode[] = [];
  for (const element of Object.values(building.elements))
    if (MEMBER_LIKE.has(element.category) && element.category !== 'equipment')
      out.push({ id: element.id, kind: element.category, tag: element.mark });
  const supports = getSupports(doc);
  for (const support of ownValues(supports.supports, supports.supportOrder))
    out.push({ id: support.id, kind: 'support', tag: support.mark });
  for (const trapeze of ownValues(supports.trapezes, supports.trapezeOrder))
    out.push({ id: trapeze.id, kind: 'trapeze', tag: trapeze.mark });
  for (const connection of steelConnectionsOf(getSteelConnections(doc))) out.push({ id: connection.id, kind: 'steelConnection' });
  for (const record of fireproofingRecords(getFireproofing(doc))) out.push({ id: record.id, kind: 'fireproofing' });
  return out;
}

function edges(doc: CadDocument): RelationEdge[] {
  const out: RelationEdge[] = [];
  const building = getBuilding(doc);
  for (const element of Object.values(building.elements)) {
    if (element.category === 'plate') out.push({ child: element.id, parent: element.memberId, relation: 'basePlateOf' });
    else if (element.category === 'connection') {
      out.push(
        { child: element.id, parent: element.rafterId, relation: 'connectsMember' },
        { child: element.id, parent: element.otherId, relation: 'connectsMember' },
      );
    } else if (element.category === 'pipeSupport') {
      out.push({ child: element.id, parent: element.pipeId, relation: 'supportsRun' });
      if (element.memberId !== null) out.push({ child: element.id, parent: element.memberId, relation: 'bearsOn' });
    }
  }
  const feet = Object.values(building.elements).flatMap((element) => {
    const foot = columnFoot(element);
    return foot === null ? [] : [{ id: element.id, foot }];
  });
  for (const footing of elementsOf(building, 'footing'))
    for (const column of feet)
      if (
        Math.abs(column.foot[0] - footing.location[0]) <= footing.width / 2 &&
        Math.abs(column.foot[1] - footing.location[1]) <= footing.length / 2
      )
        out.push({ child: column.id, parent: footing.id, relation: 'standsOn' });
  const supports = getSupports(doc);
  const bars = supports.supportOrder.length + supports.trapezeOrder.length === 0 ? [] : collectSteelBars(doc);
  for (const support of ownValues(supports.supports, supports.supportOrder)) {
    out.push({ child: support.id, parent: support.runId, relation: 'supportsRun' });
    // the member it bears on: the forced one, else the one the rule finds today (re-derived, so a moved beam changes the edge)
    const resolved = support.memberId === undefined && support.reference === undefined ? resolveSupport(doc, support, bars) : undefined;
    const member = support.memberId ?? (resolved?.ok === true ? resolved.bearing.memberId : undefined);
    if (member !== undefined) out.push({ child: support.id, parent: member, relation: 'bearsOn' });
    if (support.reference?.kind === 'slab') out.push({ child: support.id, parent: support.reference.slabId, relation: 'bearsOn' });
  }
  for (const trapeze of ownValues(supports.trapezes, supports.trapezeOrder)) {
    for (const service of trapeze.services) out.push({ child: trapeze.id, parent: service.runId, relation: 'carries' });
    const resolved = trapeze.memberId === undefined && trapeze.reference === undefined ? resolveTrapeze(doc, trapeze, bars) : undefined;
    const members =
      trapeze.memberId === undefined ? (resolved?.ok === true ? resolved.rods.map((rod) => rod.bearing.memberId) : []) : [trapeze.memberId];
    for (const member of new Set(members)) if (member !== undefined) out.push({ child: trapeze.id, parent: member, relation: 'bearsOn' });
    if (trapeze.reference?.kind === 'slab') out.push({ child: trapeze.id, parent: trapeze.reference.slabId, relation: 'bearsOn' });
  }
  for (const connection of steelConnectionsOf(getSteelConnections(doc))) {
    out.push({ child: connection.id, parent: connection.memberId, relation: 'connectsMember' });
    out.push({ child: connection.id, parent: connection.supportId, relation: 'framesInto' });
  }
  for (const record of fireproofingRecords(getFireproofing(doc)))
    out.push({ child: record.id, parent: record.hostId, relation: 'protects' });
  return out;
}

export const structureRelationships: RelationshipProvider = { name: 'structure', nodes, edges };
