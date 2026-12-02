/**
 * The service bodies that cross hosts (FR-SVC-14): the clash bodies of pipe runs, duct runs and containment runs (plugins `piping`, `hvac`, `electrical`: one solid box per
 * straight piece, an `envelope` box where the run is insulated) and the legacy pipe / tray elements. Every body becomes a centreline segment with its section.
 * @invariant bodies of other sources (supports, access parts, bundle pull zones, operator envelopes) are not services and are skipped
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { add3, scale3 } from '@lib/vec3';
import { getBuilding } from '../../building/model';
import { elementBoxes, type OrientedBox } from '../../industrial/clash/clashBoxes';
import { externalBodies } from '../../industrial/clash/clashSources';
import { getPiping } from '../../plant/piping/model';
import { getElectrical } from '../electrical/model';
import { getHvac } from '../hvac/model';
import { own } from '../shared/own';
import type { ServiceKind } from './model';

export interface ServiceSegment {
  /** Service run id (pipe run, duct run, containment run, legacy element id). */
  readonly sourceId: string;
  readonly kind: ServiceKind;
  readonly bodyId: string;
  /** `solid` = the bare service, `envelope` = with insulation. */
  readonly body: 'solid' | 'envelope';
  readonly a: Vec3;
  readonly b: Vec3;
  readonly u: Vec3;
  readonly v: Vec3;
  readonly halfU: number;
  readonly halfV: number;
  readonly shape: 'round' | 'rect';
  /** Oriented box of the body (broad phase). */
  readonly box: OrientedBox;
}

interface SourceInfo {
  readonly kind: ServiceKind;
  readonly shape: 'round' | 'rect';
}

/** Kind and section shape of the service run `group`, or null when it is not a service run. */
function sourceInfo(doc: CadDocument, group: string): SourceInfo | null {
  if (own(getPiping(doc).runs, group) !== undefined) return { kind: 'pipe', shape: 'round' };
  const duct = own(getHvac(doc).runs, group);
  if (duct !== undefined) return { kind: 'duct', shape: duct.section !== 'auto' && duct.section.shape === 'round' ? 'round' : 'rect' };
  const run = own(getElectrical(doc).runs, group);
  if (run !== undefined) return run.type === 'conduit' ? { kind: 'conduit', shape: 'round' } : { kind: 'tray', shape: 'rect' };
  return null;
}

function segmentOf(sourceId: string, info: SourceInfo, bodyId: string, body: 'solid' | 'envelope', box: OrientedBox): ServiceSegment {
  const [u, v, d] = box.axes;
  const along = scale3(d, box.half[2]);
  return {
    sourceId,
    kind: info.kind,
    bodyId,
    body,
    a: add3(box.center, scale3(along, -1)),
    b: add3(box.center, along),
    u,
    v,
    halfU: box.half[0],
    halfV: info.shape === 'round' ? box.half[0] : box.half[1],
    shape: info.shape,
    box,
  };
}

/** Every service centreline segment of the document in a deterministic order (source bodies first, then legacy elements). */
export function collectServiceSegments(doc: CadDocument): ServiceSegment[] {
  if (doc.units !== 'mm') return [];
  const segments: ServiceSegment[] = [];
  for (const body of externalBodies(doc)) {
    if (body.kind === 'clearance' || body.accessoryOf !== undefined) continue;
    const info = sourceInfo(doc, body.group);
    if (info !== null) segments.push(segmentOf(body.group, info, body.id, body.kind, body.box));
  }
  const building = getBuilding(doc);
  for (const id of building.elementOrder) {
    const element = building.elements[id];
    if (element?.category !== 'pipe' && element?.category !== 'tray') continue;
    const info: SourceInfo = element.category === 'pipe' ? { kind: 'pipe', shape: 'round' } : { kind: 'tray', shape: 'rect' };
    elementBoxes(doc, building, element).forEach((box, index) => segments.push(segmentOf(id, info, `${id}#${index}`, 'solid', box)));
  }
  return segments;
}
