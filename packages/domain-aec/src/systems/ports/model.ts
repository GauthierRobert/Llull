/**
 * `doc.systems.ports` (gap 12 FR-S3P-16, TR-S3P-06): non-piping service ports on equipment — HVAC, cableway, conduit and foundation connection points.
 * Piping nozzles stay plant equipment nozzles (`add_nozzle`); a service port is stored in the equipment frame and resolved to world on read, so it follows
 * the equipment when it moves or rotates.
 */

import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { EquipmentElement } from '@aec/building/types';
import { getBuilding } from '../../building/model';
import { directionToWorld, toWorld } from '../../plant/equipment/geometry/ports';

export const PORT_DISCIPLINES = ['hvac', 'cableway', 'conduit', 'foundation'] as const;
export type PortDiscipline = (typeof PORT_DISCIPLINES)[number];

export type PortSection =
  | { readonly shape: 'round'; readonly diameterMm: number }
  | { readonly shape: 'rect'; readonly widthMm: number; readonly depthMm: number };

export interface ServicePort {
  readonly id: string;
  /** Element id of the equipment it sits on. */
  readonly equipmentId: string;
  readonly mark: string;
  readonly discipline: PortDiscipline;
  /** Connection point in the equipment frame (origin = plan location at the level elevation), mm. */
  readonly position: Vec3;
  /** Unit vector away from the equipment, equipment frame. */
  readonly direction: Vec3;
  readonly section?: PortSection;
  /** Foundation port: anchor bolt holes [x, y] in the equipment frame, mm. */
  readonly boltHoles?: ReadonlyArray<readonly [number, number]>;
}

export interface ServicePortsSlice {
  readonly version: 1;
  readonly ports: Readonly<Record<string, ServicePort>>;
  readonly order: readonly string[];
}

export const EMPTY_PORTS: ServicePortsSlice = { version: 1, ports: {}, order: [] };

export const getServicePorts = (doc: Pick<CadDocument, 'systems'>): ServicePortsSlice => doc.systems?.ports ?? EMPTY_PORTS;

export const withServicePorts = (doc: CadDocument, ports: ServicePortsSlice): CadDocument => ({
  ...doc,
  systems: { ...doc.systems, ports },
});

/** A service port in world coordinates, with its public id `<equipment mark>:<port mark>`. */
export interface WorldServicePort {
  readonly id: string;
  readonly recordId: string;
  readonly equipmentId: string;
  readonly tag: string;
  readonly mark: string;
  readonly discipline: PortDiscipline;
  readonly position: Vec3;
  readonly direction: Vec3;
  readonly section?: PortSection;
  readonly boltHoles?: ReadonlyArray<readonly [number, number]>;
}

/** The equipment element whose mark or id is `key`, or undefined. */
export function findEquipment(doc: CadDocument, key: string): EquipmentElement | undefined {
  const building = getBuilding(doc);
  const byId = building.elements[key];
  if (byId?.category === 'equipment') return byId;
  return Object.values(building.elements).find(
    (element): element is EquipmentElement => element.category === 'equipment' && element.mark === key,
  );
}

/** World form of `port`, or null when its equipment or level no longer exists. */
export function worldPort(doc: CadDocument, port: ServicePort): WorldServicePort | null {
  const building = getBuilding(doc);
  const element = building.elements[port.equipmentId];
  if (element?.category !== 'equipment') return null;
  const level = building.levels[element.levelId];
  if (level === undefined) return null;
  return {
    id: `${element.mark}:${port.mark}`,
    recordId: port.id,
    equipmentId: element.id,
    tag: element.mark,
    mark: port.mark,
    discipline: port.discipline,
    position: toWorld(element, level, port.position),
    direction: directionToWorld(element, port.direction),
    ...(port.section === undefined ? {} : { section: port.section }),
    ...(port.boltHoles === undefined ? {} : { boltHoles: port.boltHoles }),
  };
}

/** The service port `<equipment mark>:<port mark>` in world coordinates, or null. */
export function resolveServicePort(doc: CadDocument, portId: string): WorldServicePort | null {
  const split = portId.lastIndexOf(':');
  if (split <= 0) return null;
  const element = findEquipment(doc, portId.slice(0, split));
  const mark = portId.slice(split + 1);
  if (element === undefined) return null;
  const slice = getServicePorts(doc);
  const record = slice.order
    .map((id) => own(slice.ports, id))
    .find((port) => port !== undefined && port.equipmentId === element.id && port.mark === mark);
  return record === undefined ? null : worldPort(doc, record);
}
