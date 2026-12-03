/**
 * Fireproofing as an insulation-like aspect of its host (FR-S3P-45 / FR-S3P-32), registered with the interference check through `systems/interference/aspectSources`: the box of a protected steel member grown
 * by the protection thickness across its section (`<record id>/fireproofing`, aspect `insulation`), so a service or equipment that enters the protection is a hit of the host's insulation aspect, like a pipe insulation envelope.
 * Not a `check_clashes` body. Steel and concrete structure (members, slabs, walls, columns, footings, plates, connections) and the connections / supports of the host are connected by design and never hit it.
 * @invariant pure; member hosts only (a vessel skirt / legs host has no box of its own); `zoneTopMm` is not clipped (the envelope is the whole member: conservative); none in a non-mm document or for a member without a box
 */

import type { CadDocument } from '@core/model/types';
import { getBuilding } from '../../../building/model';
import { memberFullBox } from '../../../industrial/clash/clashBoxes';
import { getSteelConnections, steelConnectionsOf } from '../../../industrial/connections/assembly/model';
import type { AspectBody } from '../../../systems/interference/aspectSources';
import { getFireproofing } from './model';

const STRUCTURE: ReadonlySet<string> = new Set([
  'member',
  'column',
  'beam',
  'slab',
  'wall',
  'curvedWall',
  'footing',
  'plate',
  'connection',
  'panel',
  'grating',
]);

export function fireproofingAspectBodies(doc: CadDocument): readonly AspectBody[] {
  const slice = getFireproofing(doc);
  if (doc.units !== 'mm' || slice.order.length === 0) return [];
  const building = getBuilding(doc);
  const structure = Object.values(building.elements)
    .filter((element) => STRUCTURE.has(element.category))
    .map((element) => element.id);
  const connections = steelConnectionsOf(getSteelConnections(doc)).map((connection) => connection.id);
  return slice.order.flatMap((id): AspectBody[] => {
    const record = slice.records[id];
    const host = record === undefined ? undefined : building.elements[record.hostId];
    if (record === undefined || host?.category !== 'member') return [];
    const box = memberFullBox(doc, building, host);
    if (box === null) return [];
    const [width, depth, along] = box.half;
    return [
      {
        id: `${record.id}/fireproofing`,
        ownerId: host.id,
        aspect: 'insulation',
        box: { ...box, half: [width + record.thicknessMm, depth + record.thicknessMm, along] },
        connectedTo: [...structure, ...connections],
      },
    ];
  });
}
