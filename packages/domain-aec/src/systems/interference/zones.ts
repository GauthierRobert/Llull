/**
 * Maintenance-aspect hits that `check_clashes` does not report: an equipment clearance zone (footprint grown by its clearance, same height) entered by a
 * cable tray, a pipe or a part of a spec-driven pipe run. Those categories are not obstacles of the clash clearance test; the interference test
 * counts them (maintenance x physical).
 * @invariant a pipe that ends in the equipment, a run attached to it (connectedTo) and parts hosted by it never count
 */

import type { CadDocument } from '@core/model/types';
import type { SpatialIndexPort } from '@core/geometry/spatialIndex';
import { fromMm } from '@core/model/units';
import { getBuilding } from '../../building/model';
import { connected } from '../../industrial/clash/clash';
import { type OrientedBox, boxOverlap, elementBoxes } from '../../industrial/clash/clashBoxes';
import { solidIndex } from '../../industrial/clash/clashBroadPhase';
import { externalBodies } from '../../industrial/clash/clashSources';
import { type InterferenceHit, sortAspects } from './severity';

const EXTRA_OBSTACLES: ReadonlySet<string> = new Set(['tray', 'pipe']);

/**
 * Zone hits of the equipment of `doc`; with `focus`, only pairs with an owner in it.
 * @invariant empty without equipment that has a clearance > 0; the tray / pipe elements and the plant bodies are found per zone through a BVH over their boxes (the all-pairs scan was quadratic: 41 s at 20 000 objects), in the same order as the scan: element order, then body order
 */
export function zoneHits(
  doc: CadDocument,
  toleranceMm: number,
  focus?: ReadonlySet<string>,
  spatialIndex?: SpatialIndexPort | null,
): InterferenceHit[] {
  const building = getBuilding(doc);
  const equipment = Object.values(building.elements).flatMap((element) =>
    element.category === 'equipment' && element.clearance > 0 ? [element] : [],
  );
  if (equipment.length === 0) return [];
  const tolerance = fromMm(doc, toleranceMm);
  const bodies = externalBodies(doc).filter((body) => body.kind === 'solid' && body.accessoryOf === undefined);
  const obstacles = Object.values(building.elements)
    .filter((element) => EXTRA_OBSTACLES.has(element.category))
    .flatMap((element) => elementBoxes(doc, building, element).map((box) => ({ element, box })));
  const obstacleIndex = solidIndex(
    obstacles.map((entry) => entry.box),
    spatialIndex,
  );
  const bodyIndex = solidIndex(
    bodies.map((body) => body.box),
    spatialIndex,
  );
  const hits: InterferenceHit[] = [];
  for (const holder of equipment) {
    for (const box of elementBoxes(doc, building, holder)) {
      const zone: OrientedBox = { ...box, half: [box.half[0] + holder.clearance, box.half[1] + holder.clearance, box.half[2]] };
      const record = (owner: string): void => {
        if (focus !== undefined && !focus.has(owner) && !focus.has(holder.id)) return;
        hits.push({
          pair: owner < holder.id ? [owner, holder.id] : [holder.id, owner],
          aspects: sortAspects('maintenance', 'physical'),
          kind: 'overlap',
        });
      };
      const seen = new Set<string>();
      for (const at of obstacleIndex?.nearBox(zone) ?? obstacles.keys()) {
        const { element, box: other } = obstacles[at] as (typeof obstacles)[number];
        if (seen.has(element.id) || boxOverlap(zone, other) <= tolerance || connected(doc, building, holder, element, box, other)) continue;
        seen.add(element.id);
        record(element.id);
      }
      for (const at of bodyIndex?.nearBox(zone) ?? bodies.keys()) {
        const body = bodies[at] as (typeof bodies)[number];
        if (!body.connectedTo.includes(holder.id) && boxOverlap(zone, body.box) > tolerance) record(body.group);
      }
    }
  }
  return hits;
}
