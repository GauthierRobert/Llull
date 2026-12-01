/**
 * Read-only views of the equipment of a document in plant coordinates (plant 11 S3D, TECHNICAL_SPEC §5.8): the rows of the equipment and nozzle sheets and
 * the input of the S3D-EQP rules. Nothing here changes a document.
 * @invariant natural order of tags; a nozzle's position and direction are the llull port's (`equipmentPorts`, outward) moved to the plant frame
 */

import { toMetres } from '@core/model/units';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { getBuilding } from '../../../../building/model';
import type { EquipmentElement } from '../../../../building/types';
import { equipmentPorts } from '../../../equipment/geometry/ports';
import { getPlantData, type PlantObject } from '../../../data/model';
import { naturalCompare } from '../../../data/naturalSort';
import { getPiping } from '../../../piping/model';
import { nominalOf, s3dSpecOf } from '../../../fabrication/pcf/pcfS3d';
import type { S3dModel } from '../model';
import { equipmentOf } from '../views/objects';
import { plantDirection, plantPoint, plantRotationDeg, secondaryVector } from './frame';

export type FlowDirection = 'in' | 'out' | 'both';

export interface NozzleView {
  /** `<tag>:<mark>`. */
  readonly portId: string;
  readonly mark: string;
  readonly dn: number;
  /** Nominal size text in the profile NPD system (`4`, `1.5`; the DN text when it has no pairing) and its size-table key (`1-1/2`). */
  readonly npd: string;
  readonly npdValue: number;
  readonly npdKey: string;
  /** The DN has a nominal size in the NPD system. */
  readonly npdPaired: boolean;
  readonly rating: string;
  readonly facing: string;
  readonly positionM: Vec3;
  readonly direction: Vec3;
  readonly secondary: Vec3;
  readonly flow: FlowDirection;
  /** The flow direction follows from at least one connected line. */
  readonly flowDerived: boolean;
  /** Smart 3D spec of the first connected routed line, '' when unconnected or unmapped. */
  readonly pipingSpec: string;
}

export interface EquipmentView {
  readonly id: string;
  readonly tag: string;
  readonly element: EquipmentElement;
  readonly plantObject: PlantObject | null;
  /** Plant class of the plant object, '' without one. */
  readonly className: string;
  readonly positionM: Vec3;
  readonly rotationDeg: number;
  readonly levelName: string;
  readonly nozzles: readonly NozzleView[];
}

/** Elevation of an equipment whose level is gone (such an equipment has no ports; S3D-EQP rules still list it at 0). */
const NO_LEVEL_ELEVATION = 0;

type End = 'from' | 'to';

interface Connection {
  readonly end: End;
  readonly lineSpec: string;
}

const connectionKey = (equipmentId: string, nozzleMark: string): string => `${equipmentId}\u0000${nozzleMark}`;

/** Connections of the routed runs, by `<equipment id>\0<nozzle mark>`: a run that starts at a nozzle takes flow from the equipment (`from`). */
function connectionsOf(doc: CadDocument): ReadonlyMap<string, Connection[]> {
  const piping = getPiping(doc);
  const found = new Map<string, Connection[]>();
  for (const id of piping.runOrder) {
    const run = piping.runs[id];
    const lineSpec = run === undefined ? '' : (piping.lines[run.lineId]?.spec ?? '');
    for (const [end, ref] of [
      ['from', run?.start.ref],
      ['to', run?.end.ref],
    ] as const) {
      if (ref?.kind !== 'nozzle') continue;
      const key = connectionKey(ref.equipmentId, ref.nozzleId);
      found.set(key, [...(found.get(key) ?? []), { end, lineSpec }]);
    }
  }
  return found;
}

function flowOf(connections: readonly Connection[]): { flow: FlowDirection; derived: boolean } {
  if (connections.length === 0) return { flow: 'both', derived: false };
  if (connections.every((connection) => connection.end === 'to')) return { flow: 'in', derived: true };
  if (connections.every((connection) => connection.end === 'from')) return { flow: 'out', derived: true };
  return { flow: 'both', derived: false };
}

function nozzleViews(
  doc: CadDocument,
  s3d: S3dModel,
  element: EquipmentElement,
  tag: string,
  connections: ReadonlyMap<string, Connection[]>,
): NozzleView[] {
  const { origin, units } = s3d.profile;
  const frameX = plantDirection(origin, [Math.cos(element.angle), Math.sin(element.angle), 0]);
  const ports = [...equipmentPorts(doc, element)].sort((a, b) => naturalCompare(a.mark, b.mark));
  return ports.map((port): NozzleView => {
    const connected = connections.get(connectionKey(element.id, port.mark)) ?? [];
    const { flow, derived } = flowOf(connected);
    const nominal = nominalOf(port.dn, units.npdSystem);
    const direction = plantDirection(origin, port.direction);
    const position = plantPoint(origin, [
      toMetres(doc, port.position[0]),
      toMetres(doc, port.position[1]),
      toMetres(doc, port.position[2]),
    ]);
    const specId = connected.find((connection) => connection.lineSpec !== '')?.lineSpec;
    return {
      portId: `${tag}:${port.mark}`,
      mark: port.mark,
      dn: port.dn,
      npd: nominal?.text ?? String(port.dn),
      npdValue: nominal?.value ?? port.dn,
      npdKey: nominal?.key ?? String(port.dn),
      npdPaired: nominal !== null,
      rating: port.rating,
      facing: port.facing,
      positionM: position,
      direction,
      secondary: secondaryVector(direction, frameX),
      flow,
      flowDerived: derived,
      pipingSpec: specId === undefined ? '' : s3dSpecOf(s3d, specId),
    };
  });
}

/** The equipment of `scope` (default all) as sheet rows: plant tag (else the equipment mark), plant class, plant position and nozzles; natural order of tags. */
export function equipmentViews(doc: CadDocument, s3d: S3dModel, scope?: ReadonlySet<string>): EquipmentView[] {
  const building = getBuilding(doc);
  const data = getPlantData(doc);
  const objects = new Map<string, PlantObject>();
  for (const id of data.objectOrder) {
    const object = data.objects[id];
    if (object?.target.kind === 'buildingElement') objects.set(object.target.id, object);
  }
  const connections = connectionsOf(doc);
  return equipmentOf(doc, scope)
    .map((element): EquipmentView => {
      const plantObject = objects.get(element.id) ?? null;
      const tag = plantObject === null || plantObject.tag.trim() === '' ? element.mark : plantObject.tag;
      const level = building.levels[element.levelId];
      const datum: Vec3 = [
        toMetres(doc, element.location[0]),
        toMetres(doc, element.location[1]),
        toMetres(doc, level === undefined ? NO_LEVEL_ELEVATION : level.elevation),
      ];
      return {
        id: element.id,
        tag,
        element,
        plantObject,
        className: plantObject?.className ?? '',
        positionM: plantPoint(s3d.profile.origin, datum),
        rotationDeg: plantRotationDeg(s3d.profile.origin, element.angle),
        levelName: level?.name ?? '',
        nozzles: nozzleViews(doc, s3d, element, tag, connections),
      };
    })
    .sort((a, b) => naturalCompare(a.tag, b.tag) || naturalCompare(a.id, b.id));
}
