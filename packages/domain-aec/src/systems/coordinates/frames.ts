/** The frames of a document under one interface (TR-SVC-13): local systems, ship frame tables, alignment frames and the map conversion, found by id or name. */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { alignmentLength, endStation, pointAtStation, stationOffset } from '../../civil/alignment/alignmentGeometry';
import { getCivil } from '../../civil/model';
import { appendAll } from '@lib/appendAll';
import { ownValues } from '../shared/own';
import { alignmentFromWorld, alignmentToWorld } from './alignmentFrame';
import { labelled, toLocal, toWorld } from './frame';
import { effectiveMapConversion, fromMap, toMap } from './mapConversion';
import { MAP_FRAME, WORLD_FRAME, findNamed, getCoordinates, type AlignmentFrame, type CoordinatesSlice, type ShipFrames } from './model';
import { framePosition, nearestFrame, frameNumberOfLabel, shipFromWorld, shipToWorld } from './shipFrames';

export type FrameKind = 'local' | 'ship' | 'alignment' | 'map';

export interface ResolvedFrame {
  readonly kind: FrameKind;
  readonly id: string;
  readonly name: string;
  /** True when frame coordinates map to world by a rigid / similarity transform (a box stays a box up to rotation); false for alignments. */
  readonly affine: boolean;
  /** Names of the three frame coordinates, in order. */
  readonly axes: readonly [string, string, string];
  /** Frame coordinates -> world mm; null when the input has no world position (an alignment station before its start). */
  toWorld(point: Vec3): Vec3 | null;
  /** World mm -> frame coordinates; null when the point has no coordinates in the frame (before the start of an alignment). */
  fromWorld(point: Vec3): Vec3 | null;
  /** Extra report fields for frame coordinates (null = no coordinates): frame number + offset, station + offset, map E / N / H, labelled axes. */
  describe(coordinates: Vec3 | null): Readonly<Record<string, unknown>>;
  /** First coordinate (ship x, mm) of a frame label ("Fr50") or number; null when it is not a frame of the table. Ship frames only. */
  frameToCoordinate?(frame: string | number): number | null;
}

function localFrame(system: CoordinatesSlice['systems'][string]): ResolvedFrame {
  return {
    kind: 'local',
    id: system.id,
    name: system.name,
    affine: true,
    axes: system.axisNames,
    toWorld: (point) => toWorld(system, point),
    fromWorld: (point) => toLocal(system, point),
    describe: (coordinates) => (coordinates === null ? {} : { labelled: labelled(system, coordinates) }),
  };
}

function shipFrame(ship: ShipFrames): ResolvedFrame {
  return {
    kind: 'ship',
    id: ship.id,
    name: ship.name,
    affine: true,
    axes: ['x', 'y', 'z'],
    toWorld: (point) => shipToWorld(ship, point),
    fromWorld: (point) => shipFromWorld(ship, point),
    describe: (coordinates) => {
      if (coordinates === null) return {};
      const near = nearestFrame(ship, coordinates[0]);
      return {
        frame: near.label,
        frameNumber: near.number,
        offsetMm: near.offsetMm,
        labelled: { x: coordinates[0], y: coordinates[1], z: coordinates[2] },
      };
    },
    frameToCoordinate: (frame) => {
      const number = typeof frame === 'number' ? frame : frameNumberOfLabel(ship.prefix, frame);
      return number === null ? null : framePosition(ship.spacing, number);
    },
  };
}

function ownAlignmentFrame(alignment: AlignmentFrame): ResolvedFrame {
  return {
    kind: 'alignment',
    id: alignment.id,
    name: alignment.name,
    affine: false,
    axes: ['station', 'offset', 'z'],
    toWorld: (point) => {
      const xy = alignmentToWorld(alignment, point[0], point[1]);
      return xy === null ? null : [xy[0], xy[1], point[2]];
    },
    fromWorld: (point) => {
      const found = alignmentFromWorld(alignment, [point[0], point[1]]);
      return found === null ? null : [found.station, found.offset, point[2]];
    },
    describe: describeAlignment,
  };
}

function describeAlignment(coordinates: Vec3 | null): Readonly<Record<string, unknown>> {
  return coordinates === null
    ? { station: null, offset: null, beforeStart: true }
    : { station: coordinates[0], offset: coordinates[1], elevation: coordinates[2] };
}

/** An alignment frame that reads the geometry of a civil alignment (offset positive right: civil offsets are left positive). */
function civilAlignmentFrame(doc: CadDocument, alignment: AlignmentFrame): ResolvedFrame | undefined {
  const object = getCivil(doc).objects[alignment.civilAlignment ?? ''];
  if (object === undefined || object.category !== 'alignment') return undefined;
  const [first, last] = [object.startStation, endStation(object)];
  return {
    kind: 'alignment',
    id: alignment.id,
    name: alignment.name,
    affine: false,
    axes: ['station', 'offset', 'z'],
    toWorld: (point) => {
      const at = point[0] >= first && point[0] <= last && alignmentLength(object) > 0 ? pointAtStation(object, point[0]) : null;
      if (at === null) return null;
      return [at.point[0] + point[1] * Math.sin(at.direction), at.point[1] - point[1] * Math.cos(at.direction), point[2]];
    },
    fromWorld: (point) => {
      const found = stationOffset(object, [point[0], point[1]]);
      if (found === null) return null;
      const inside = found.station >= first && found.station <= last;
      const beyond = Math.hypot(point[0] - found.point[0], point[1] - found.point[1]) - Math.abs(found.offset) > 1e-6;
      return inside && !beyond ? [found.station, -found.offset, point[2]] : null;
    },
    describe: describeAlignment,
  };
}

function mapFrame(doc: CadDocument): ResolvedFrame | undefined {
  const effective = effectiveMapConversion(doc);
  if (effective === undefined) return undefined;
  const { map } = effective;
  return {
    kind: 'map',
    id: MAP_FRAME,
    name: MAP_FRAME,
    affine: true,
    axes: ['E', 'N', 'H'],
    toWorld: (point) => fromMap(map, point),
    fromWorld: (point) => toMap(map, point),
    describe: (coordinates) =>
      coordinates === null ? {} : { map: coordinates, labelled: { E: coordinates[0], N: coordinates[1], H: coordinates[2] } },
  };
}

const resolveAlignment = (doc: CadDocument, alignment: AlignmentFrame): ResolvedFrame | undefined =>
  alignment.civilAlignment === undefined ? ownAlignmentFrame(alignment) : civilAlignmentFrame(doc, alignment);

/** The frame an agent names by id or name (any kind; "map" is the map conversion); undefined when unknown. */
export function resolveFrame(doc: CadDocument, reference: string): ResolvedFrame | undefined {
  const slice = getCoordinates(doc);
  const system = findNamed(slice.systems, slice.systemOrder, reference);
  if (system !== undefined) return localFrame(system);
  const ship = findNamed(slice.ships ?? {}, slice.shipOrder ?? [], reference);
  if (ship !== undefined) return shipFrame(ship);
  const alignment = findNamed(slice.alignments ?? {}, slice.alignmentOrder ?? [], reference);
  if (alignment !== undefined) return resolveAlignment(doc, alignment);
  return reference === MAP_FRAME ? mapFrame(doc) : undefined;
}

/** True when `name` cannot name a new frame: the reserved "map" / "world", or the name or the id of any frame (system, ship, alignment): references match ids first. */
export function frameNameTaken(slice: CoordinatesSlice, name: string): boolean {
  if (name === MAP_FRAME || name === WORLD_FRAME) return true;
  const frames = [...Object.values(slice.systems), ...Object.values(slice.ships ?? {}), ...Object.values(slice.alignments ?? {})];
  return frames.some((frame) => frame.name === name || frame.id === name);
}

/** Every frame of the document in definition order (systems, ships, alignments, map). */
export function listFrames(doc: CadDocument): ResolvedFrame[] {
  const slice = getCoordinates(doc);
  const frames: ResolvedFrame[] = ownValues(slice.systems, slice.systemOrder).map(localFrame);
  appendAll(frames, ownValues(slice.ships ?? {}, slice.shipOrder ?? []).map(shipFrame));
  for (const alignment of ownValues(slice.alignments ?? {}, slice.alignmentOrder ?? [])) {
    const frame = resolveAlignment(doc, alignment);
    if (frame !== undefined) frames.push(frame);
  }
  const map = mapFrame(doc);
  if (map !== undefined) frames.push(map);
  return frames;
}
