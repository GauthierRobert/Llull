/**
 * Hits of the maintenance / operational / insulation envelopes of parts (S3P-REF-06, fireproofing): another object's solid body (a building element or a registered clash-source solid) that enters an envelope of the
 * registered aspect sources is a hit of the envelope's aspect against that object's physical aspect.
 * @invariant the owner never hits its own envelope; bodies of the owner's group, listed in the envelope's `connectedTo`, or connected by design to the owner (their own `connectedTo` names it: a tap, a support, a trapeze) never count; empty without registered envelopes and for an aspect set to `off`;
 *   candidates are found per envelope through a BVH over the solid boxes (as `zoneHits`), in obstacle order; with `focus`, only pairs with an object in it
 */

import type { CadDocument } from '@core/model/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { fromMm } from '@core/model/units';
import { getBuilding } from '../../building/model';
import { boxOverlap, elementBoxes, type OrientedBox } from '../../industrial/clash/clashBoxes';
import { solidIndex } from '../../industrial/clash/clashBroadPhase';
import { externalBodies } from '../../industrial/clash/clashSources';
import { aspectBodies } from './aspectSources';
import type { Aspect, AspectSetting } from './model';
import { type InterferenceHit, sortAspects } from './severity';

interface Obstacle {
  readonly owner: string;
  readonly ids: readonly string[];
  /** Objects this body is connected to by design (a clash-source body's `connectedTo`). */
  readonly connectedTo: readonly string[];
  readonly box: OrientedBox;
}

/** Solid bodies an envelope can be entered by: building elements (owner = the element id) and the solid clash-source bodies (owner = their group). */
function obstacles(doc: CadDocument): Obstacle[] {
  const building = getBuilding(doc);
  const elements = Object.values(building.elements).flatMap((element) =>
    elementBoxes(doc, building, element).map((box): Obstacle => ({ owner: element.id, ids: [element.id], connectedTo: [], box })),
  );
  const bodies = externalBodies(doc)
    .filter((body) => body.kind === 'solid' && body.accessoryOf === undefined)
    .map((body): Obstacle => ({ owner: body.group, ids: [body.id, body.group], connectedTo: body.connectedTo, box: body.box }));
  return [...elements, ...bodies];
}

/** `settings` (the slice aspects) switch an aspect off: an envelope of an off aspect, or any envelope while physical is off, is not computed. */
export function aspectHits(
  doc: CadDocument,
  toleranceMm: number,
  focus?: ReadonlySet<string>,
  spatialIndex?: SpatialIndexPort | null,
  settings?: Readonly<Record<Aspect, AspectSetting>>,
): InterferenceHit[] {
  if (doc.units !== 'mm' || settings?.physical === 'off') return [];
  const envelopes = aspectBodies(doc).filter((envelope) => settings?.[envelope.aspect] !== 'off');
  if (envelopes.length === 0) return [];
  const tolerance = fromMm(doc, toleranceMm);
  const solids = obstacles(doc);
  const index = solidIndex(
    solids.map((solid) => solid.box),
    spatialIndex,
  );
  const hits: InterferenceHit[] = [];
  for (const envelope of envelopes) {
    for (const at of index?.nearBox(envelope.box) ?? solids.keys()) {
      const solid = solids[at] as Obstacle;
      if (solid.owner === envelope.ownerId || solid.connectedTo.includes(envelope.ownerId)) continue;
      if (focus !== undefined && !focus.has(solid.owner) && !focus.has(envelope.ownerId)) continue;
      if (!(boxOverlap(envelope.box, solid.box) > tolerance) || solid.ids.some((id) => envelope.connectedTo.includes(id))) continue;
      hits.push({
        pair: solid.owner < envelope.ownerId ? [solid.owner, envelope.ownerId] : [envelope.ownerId, solid.owner],
        aspects: sortAspects(envelope.aspect, 'physical'),
        kind: 'overlap',
      });
    }
  }
  return hits;
}
