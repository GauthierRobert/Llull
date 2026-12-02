/**
 * `doc.plant.steelConnections` (gap 12 S3P-M9, FR-S3P-48, S3P-STR-03 / 04): steel connections by rule as records at a member end - frame connections (end offsets) and assembly
 * connections (shear clip angles, fin plates, gussets, splices) with their cope / cutback and derived plate, angle and bolt quantities. The records carry detailing quantities, not solids:
 * quantities are re-derived from the rule table and the members' sections on every read. mm only.
 */

import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import { ownValues } from '../../../systems/shared/own';

export const CONNECTION_KINDS = ['frame', 'shear_clip', 'fin_plate', 'gusset', 'splice'] as const;
export type ConnectionKind = (typeof CONNECTION_KINDS)[number];
export const FRAME_TYPES = ['axis_along', 'flush', 'gap', 'seated'] as const;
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

export interface SteelConnection {
  readonly id: string;
  readonly kind: ConnectionKind;
  /** The member whose end is connected. */
  readonly memberId: string;
  readonly end: 'start' | 'end';
  /** The member it frames into (support); for a splice the member it continues. */
  readonly supportId: string;
  /** Node: the member end in world mm when the connection was made. */
  readonly nodeMm: Vec3;
  /** Frame connections only. */
  readonly frameType?: FrameType;
  readonly gapMm?: number;
  /** Frame connections only: the member end moved by this vector (world mm) to reach the connected position. */
  readonly movedByMm?: Vec3;
  readonly cope?: CopeCut;
  readonly detail?: ConnectionDetail;
}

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
