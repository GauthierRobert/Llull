/**
 * ELC_OPEN_END: a run end connected to nothing. An end is connected when it meets another run (end to end, or inside one of its segments, any class), lies
 * above the plan footprint of equipment whose top is not higher than the end (the drop target), or is where a stored cable path attaches. Every other end is open
 * (a warning: a free end of a tray is sometimes intended).
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { elementsOf, getBuilding } from '../../../building/model';
import type { ContainmentGraph } from '../graph/containmentGraph';
import { TOUCH_TOLERANCE_MM, pointKey, segmentIndex, touchingSegments } from '../graph/junctions';
import { getServicePorts, worldPort } from '../../ports/model';
import type { ElectricalSlice } from '../model';

const PORT_TOLERANCE_MM = 1e-3;
import type { Finding } from './finding';

interface Footprint {
  readonly centre: readonly [number, number];
  readonly top: number;
  readonly half: readonly [number, number];
  readonly cos: number;
  readonly sin: number;
}

/** Plan footprints of the equipment, built once per check. */
function footprints(doc: CadDocument): Footprint[] {
  const building = getBuilding(doc);
  return elementsOf(building, 'equipment').flatMap((equipment) => {
    const level = building.levels[equipment.levelId];
    return level === undefined
      ? []
      : [
          {
            centre: [equipment.location[0], equipment.location[1]] as const,
            top: level.elevation + equipment.size[2],
            half: [equipment.size[0] / 2, equipment.size[1] / 2] as const,
            cos: Math.cos(-equipment.angle),
            sin: Math.sin(-equipment.angle),
          },
        ];
  });
}

function above(equipment: readonly Footprint[], point: Vec3): boolean {
  return equipment.some((foot) => {
    if (foot.top > point[2] + TOUCH_TOLERANCE_MM) return false;
    const [dx, dy] = [point[0] - foot.centre[0], point[1] - foot.centre[1]];
    const [x, y] = [dx * foot.cos - dy * foot.sin, dx * foot.sin + dy * foot.cos];
    return Math.abs(x) <= foot.half[0] + TOUCH_TOLERANCE_MM && Math.abs(y) <= foot.half[1] + TOUCH_TOLERANCE_MM;
  });
}

/** True while the service port record `portId` still resolves (equipment present) and lies at `point`, as route_duct checks its port ends. */
function onServicePort(doc: CadDocument, portId: string, point: Vec3): boolean {
  const record = getServicePorts(doc).ports[portId];
  const world = record === undefined || !Object.hasOwn(getServicePorts(doc).ports, portId) ? null : worldPort(doc, record);
  return (
    world !== null &&
    Math.hypot(world.position[0] - point[0], world.position[1] - point[1], world.position[2] - point[2]) <= PORT_TOLERANCE_MM
  );
}

export function openEndFindings(doc: CadDocument, electrical: ElectricalSlice, graph: ContainmentGraph): Finding[] {
  const index = segmentIndex(electrical, graph.geometry);
  const ends: Array<{ runId: string; end: 'start' | 'end'; point: Vec3 }> = [];
  const runsAt = new Map<string, Set<string>>();
  const note = (end: { runId: string; point: Vec3 }): void => {
    const key = pointKey(end.point);
    const set = runsAt.get(key);
    if (set === undefined) runsAt.set(key, new Set([end.runId]));
    else set.add(end.runId);
  };
  for (const [runId, geometry] of graph.geometry) {
    for (const [end, point] of [
      ['start', geometry.points[0]],
      ['end', geometry.points.at(-1)],
    ] as const) {
      ends.push({ runId, end, point: point as Vec3 });
      note({ runId, point: point as Vec3 });
    }
    for (const vertex of geometry.points.slice(1, -1)) note({ runId, point: vertex });
  }
  const attached = new Set(
    Object.values(electrical.paths).flatMap((path) =>
      [path.points[1], path.points.at(-2)].flatMap((p) => (p === undefined ? [] : [pointKey(p)])),
    ),
  );
  const equipment = footprints(doc);
  const findings: Finding[] = [];
  for (const end of ends) {
    const key = pointKey(end.point);
    const others = runsAt.get(key);
    const joined = others !== undefined && [...others].some((id) => id !== end.runId);
    const run = electrical.runs[end.runId];
    const portId = end.end === 'start' ? run?.fromPortId : run?.toPortId;
    const onPort = portId !== undefined && onServicePort(doc, portId, end.point);
    if (joined || onPort || attached.has(key) || touchingSegments(index, end).length > 0 || above(equipment, end.point)) continue;
    findings.push({
      code: 'ELC_OPEN_END',
      severity: 'warning',
      message: `run ${end.runId} ${end.end} at ${end.point.map((v) => +v.toFixed(1)).join(', ')} is connected to no run and no equipment`,
      ids: [end.runId],
      detail: { end: end.end, x: end.point[0], y: end.point[1], z: end.point[2] },
    });
  }
  return findings;
}
