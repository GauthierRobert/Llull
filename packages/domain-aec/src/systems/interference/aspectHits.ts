/**
 * Hits of the maintenance / operational envelopes of parts (S3P-REF-06): another object's solid body (a building element or a registered clash-source solid) that enters an envelope of the
 * registered aspect sources is a hit of the envelope's aspect against that object's physical aspect.
 * @invariant the owner never hits its own envelope; bodies of the owner's group or listed in `connectedTo` never count; empty without registered envelopes; with `focus`, only pairs with an object in it
 */

import type { CadDocument } from '@core/model/types';
import { fromMm } from '@core/model/units';
import { getBuilding } from '../../building/model';
import { boxExtent, boxOverlap, elementBoxes, type OrientedBox } from '../../industrial/clash/clashBoxes';
import { externalBodies } from '../../industrial/clash/clashSources';
import { aspectBodies } from './aspectSources';
import { type InterferenceHit, sortAspects } from './severity';

interface Obstacle {
  readonly owner: string;
  readonly ids: readonly string[];
  readonly box: OrientedBox;
  readonly min: readonly number[];
  readonly max: readonly number[];
}

const obstacle = (owner: string, ids: readonly string[], box: OrientedBox): Obstacle => ({ owner, ids, box, ...boxExtent(box) });

/** Solid bodies an envelope can be entered by: building elements (owner = the element id) and the solid clash-source bodies (owner = their group). */
function obstacles(doc: CadDocument): Obstacle[] {
  const building = getBuilding(doc);
  const elements = Object.values(building.elements).flatMap((element) =>
    elementBoxes(doc, building, element).map((box) => obstacle(element.id, [element.id], box)),
  );
  const bodies = externalBodies(doc)
    .filter((body) => body.kind === 'solid' && body.accessoryOf === undefined)
    .map((body) => obstacle(body.group, [body.id, body.group], body.box));
  return [...elements, ...bodies];
}

const apart = (a: Obstacle, b: { min: readonly number[]; max: readonly number[] }, margin: number): boolean =>
  [0, 1, 2].some(
    (axis) => (a.min[axis] as number) > (b.max[axis] as number) - margin || (a.max[axis] as number) < (b.min[axis] as number) + margin,
  );

export function aspectHits(doc: CadDocument, toleranceMm: number, focus?: ReadonlySet<string>): InterferenceHit[] {
  if (doc.units !== 'mm') return [];
  const envelopes = aspectBodies(doc);
  if (envelopes.length === 0) return [];
  const tolerance = fromMm(doc, toleranceMm);
  const solids = obstacles(doc);
  const hits: InterferenceHit[] = [];
  for (const envelope of envelopes) {
    const zone = obstacle(envelope.ownerId, [envelope.id], envelope.box);
    for (const solid of solids) {
      if (solid.owner === envelope.ownerId || solid.ids.some((id) => envelope.connectedTo.includes(id))) continue;
      if (focus !== undefined && !focus.has(solid.owner) && !focus.has(envelope.ownerId)) continue;
      if (apart(solid, zone, tolerance) || !(boxOverlap(zone.box, solid.box) > tolerance)) continue;
      hits.push({
        pair: solid.owner < envelope.ownerId ? [solid.owner, envelope.ownerId] : [envelope.ownerId, solid.owner],
        aspects: sortAspects(envelope.aspect, 'physical'),
        kind: 'overlap',
      });
    }
  }
  return hits;
}
