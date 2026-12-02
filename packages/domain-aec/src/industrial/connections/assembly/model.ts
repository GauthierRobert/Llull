/**
 * `doc.plant.steelConnections` (gap 12 S3P-M9, FR-S3P-48, S3P-STR-03 / 04): steel connections by rule as records at a member end - frame connections (end offsets, re-evaluated when the
 * support moves) and assembly connections (shear clip angles, fin plates, gussets, splices) with their cope / cutback. Inputs are stored; quantities and bodies are derived on read. mm only.
 */

import type { CadDocument } from '@core/model/types';
import { ownValues } from '../../../systems/shared/own';

export const CONNECTION_KINDS = ['frame', 'shear_clip', 'fin_plate', 'gusset', 'splice'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
export const FRAME_TYPES = ['axis_along', 'flush', 'gap', 'seated', 'align'] as const;
export type FrameType = (typeof FRAME_TYPES)[number];

export interface CopeCut {
  /** Depth of the top-flange cope below the top of the supported beam, mm. */
  readonly depthMm: number;
  /** Length of the cope along the supported beam from its end, mm. */
  readonly lengthMm: number;
}

export interface ConnectionDetail {
  /** Plate (fin plate, gusset, web / flange splice plates) thickness, mm. */
  readonly plateThicknessMm?: number;
  readonly plateWidthMm?: number;
  readonly plateHeightMm?: number;
  /** Clip angle: leg and thickness, mm (a pair per connection). */
  readonly angleLegMm?: number;
  readonly angleThicknessMm?: number;
  readonly lengthMm?: number;
  readonly boltCount: number;
  readonly boltDiameterMm: number;
  readonly weldLengthMm: number;
  readonly massKg: number;
  /** Mass removed by the cope, kg (not part of massKg). */
  readonly copeRemovedKg: number;
}

/**
 * A connection stores its INPUTS only (kind, member end, support, frame type, gap, bolt size, cope on / off): nodes, copes, plate / angle / bolt quantities and the bodies are
 * re-derived from the members' current geometry and sections on every read (`derive.ts`), so a resized or moved member re-derives them (L8).
 */
export interface SteelConnection {
  readonly id: string;
  readonly kind: ConnectionKind;
  /** The member whose end is connected. */
  readonly memberId: string;
  readonly end: 'start' | 'end';
  /** The member it frames into (support); for a splice the member it continues. */
  readonly supportId: string;
  /** Frame connections only. */
  readonly frameType?: FrameType;
  readonly gapMm?: number;
  /** Assembly connections only. */
  readonly boltDiameterMm?: number;
  /** Assembly shear clip / fin plate: cope a flush supported beam (default on). */
  readonly cope?: boolean;
}

/** A member end has at most one frame connection and one assembly connection: the key of that slot. */
export const connectionSlot = (connection: Pick<SteelConnection, 'kind' | 'memberId' | 'end'>): string =>
  `${connection.kind === 'frame' ? 'frame' : 'assembly'}:${connection.memberId}:${connection.end}`;

export interface SteelConnectionsSlice {
  readonly version: 1;
  readonly connections: Readonly<Record<string, SteelConnection>>;
  readonly order: readonly string[];
}

export const EMPTY_STEEL_CONNECTIONS: SteelConnectionsSlice = { version: 1, connections: {}, order: [] };

export const getSteelConnections = (doc: Pick<CadDocument, 'plant'>): SteelConnectionsSlice =>
  doc.plant?.steelConnections ?? EMPTY_STEEL_CONNECTIONS;

export const withSteelConnections = (doc: CadDocument, steelConnections: SteelConnectionsSlice): CadDocument => ({
  ...doc,
  plant: { ...doc.plant, steelConnections },
});

export const steelConnectionsOf = (slice: SteelConnectionsSlice): SteelConnection[] => ownValues(slice.connections, slice.order);
