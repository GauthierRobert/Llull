/**
 * A trapeze as it is now (S3P-HSP-05, TR-SVC-05): its services' pipes, the strut axis (horizontal, across the first service), where every service sits along
 * the strut (derived from the run geometry at the support point: the strut crosses each pipe, so a later service's `alongMm` is only a hint), the strut level
 * (its top under the lowest pipe surface), and the two rods hung from the steel / reference above (posts standing on the one below) with their lengths.
 * Nothing here is stored: a moved pipe, member or plane re-derives it.
 * @invariant pure; mm
 */

import { maxOf, minOf } from '@lib/arrayExtrema';
import { own } from '../shared/own';
import type { CadDocument } from '@core/model/types';
import type { Vec3 } from '@core/model/vectors';
import type { SteelBar } from '../../industrial/steelDesign/steelMemberBars';
import { getSupports, type PlacedTrapeze, type SupportComponent, type TrapezeService } from './model';
import { carrierAt, type Carrier } from './carriers';
import { memberBearing, planeBearing, type SupportBearing, type UnresolvedSupport } from './resolve';
import type { CatalogRow } from './strut';

/** Strut depth drawn when its row gives no `heightMm`, and the post / rod section drawn, mm (display proportions). */
export const DEFAULT_STRUT_MM = 41;
/** Services whose lines are not parallel within this (|cross| of the unit directions) are not on one strut; two pipes closer than their radii overlap (tolerances, mm). */
const PARALLEL = 1e-6;

export interface ResolvedService {
  readonly index: number;
  readonly service: TrapezeService;
  /** The pipe, duct or tray this service is, read where the strut crosses it. */
  readonly carrier: Carrier;
  /** Distance along the run where the strut crosses it, mm. */
  readonly alongMm: number;
  /** Position along the strut from the left rod, mm. */
  readonly xMm: number;
}

export interface ResolvedRod {
  readonly side: 'left' | 'right';
  /** Plan point of the rod / post. */
  readonly xy: readonly [number, number];
  readonly bearing: SupportBearing;
  /** Rod / post length between the strut and the structure part, mm. */
  readonly lengthMm: number;
}

export interface ResolvedTrapeze {
  readonly ok: true;
  readonly trapeze: PlacedTrapeze;
  readonly strut: CatalogRow;
  readonly structure?: CatalogRow;
  /** Unit horizontal direction of the strut from the left rod to the right rod. */
  readonly axis: readonly [number, number];
  readonly topMm: number;
  readonly bottomMm: number;
  readonly services: readonly ResolvedService[];
  readonly rods: readonly [ResolvedRod, ResolvedRod];
  /** Largest pipe DN on the strut (0 without pipes) (the size limit of the rod rows). */
  readonly maxDn: number;
}

export interface UnresolvedTrapeze {
  readonly ok: false;
  readonly trapeze: PlacedTrapeze;
  readonly code: UnresolvedSupport['code'] | 'HSP_TRAPEZE_GEOMETRY' | 'HSP_TRAPEZE_SPAN' | 'HSP_TRAPEZE_STRUT';
  readonly reason: string;
}

/** Catalogue rows of component type `type` in catalogue order. */
export function catalogRows(doc: CadDocument, type: string): CatalogRow[] {
  const supports = getSupports(doc);
  return supports.catalogOrder.flatMap((catalogId) =>
    (own(supports.catalogs, catalogId)?.components ?? [])
      .filter((row: SupportComponent) => row.type === type)
      .map((row) => ({ row, catalogId })),
  );
}

const fail = (trapeze: PlacedTrapeze, code: UnresolvedTrapeze['code'], reason: string): UnresolvedTrapeze => ({
  ok: false,
  trapeze,
  code,
  reason,
});

/** The carriers of every service, the strut axis across the first one, and where each is crossed (offset along the strut from the first service, mm). */
function crossServices(
  doc: CadDocument,
  trapeze: PlacedTrapeze,
):
  | { stations: Array<{ carrier: Carrier; alongMm: number; s: number }>; axis: readonly [number, number]; origin: Vec3 }
  | UnresolvedTrapeze {
  const crossed: Array<{ carrier: Carrier; alongMm: number }> = [];
  let first: Carrier | undefined;
  let axis: readonly [number, number] = [0, 1];
  for (const [index, service] of trapeze.services.entries()) {
    let carrier = carrierAt(doc, service, service.alongMm);
    if ('code' in carrier) return fail(trapeze, carrier.code, `service ${index + 1}: ${carrier.reason}`);
    let alongMm = service.alongMm;
    if (first === undefined) {
      if (!carrier.horizontal) return fail(trapeze, 'HSP_TRAPEZE_GEOMETRY', `service 1 (run ${service.runId}) is not on a horizontal leg`);
      first = carrier;
      axis = [-carrier.direction[1], carrier.direction[0]];
    } else {
      const along = carrier.direction[0] * first.direction[0] + carrier.direction[1] * first.direction[1];
      const cross = carrier.direction[0] * first.direction[1] - carrier.direction[1] * first.direction[0];
      if (!carrier.horizontal || Math.abs(cross) > PARALLEL)
        return fail(
          trapeze,
          'HSP_TRAPEZE_GEOMETRY',
          `service ${index + 1} (run ${service.runId}) is not horizontal and parallel to service 1`,
        );
      const lateral = (carrier.point[0] - first.point[0]) * first.direction[0] + (carrier.point[1] - first.point[1]) * first.direction[1];
      alongMm = service.alongMm - lateral / along;
      const meeting = carrierAt(doc, service, alongMm);
      if ('code' in meeting || !meeting.horizontal || meeting.leg !== carrier.leg)
        return fail(
          trapeze,
          'HSP_TRAPEZE_GEOMETRY',
          `the strut does not cross service ${index + 1} (run ${service.runId}) on the leg of its alongMm`,
        );
      carrier = meeting;
    }
    crossed.push({ carrier, alongMm });
  }
  const base = (first as Carrier).point;
  const stations = crossed.map((item) => ({
    ...item,
    s: (item.carrier.point[0] - base[0]) * axis[0] + (item.carrier.point[1] - base[1]) * axis[1],
  }));
  return { stations, axis, origin: base };
}

/** The rod / post of one side: structure above (hung) or below (posted) the strut at `xy`. */
function rodAt(
  doc: CadDocument,
  bars: readonly SteelBar[],
  trapeze: PlacedTrapeze,
  side: 'left' | 'right',
  xy: readonly [number, number],
  strut: { topMm: number; bottomMm: number },
  structureMm: number,
): ResolvedRod | Pick<UnresolvedTrapeze, 'code' | 'reason'> {
  const hung = trapeze.mounting === 'hung';
  const point: Vec3 = [xy[0], xy[1], hung ? strut.topMm : strut.bottomMm];
  const bearing =
    trapeze.reference === undefined
      ? memberBearing(bars, point, 0, hung, trapeze.memberId)
      : planeBearing(doc, trapeze.reference, point, 0, hung, hung ? 'hung trapeze' : 'posted trapeze');
  if (typeof bearing === 'string') return { code: 'HSP_NO_STEEL', reason: `${side} ${hung ? 'rod' : 'post'}: ${bearing}` };
  if ('code' in bearing) return { code: bearing.code, reason: `${side} ${hung ? 'rod' : 'post'}: ${bearing.reason}` };
  const lengthMm = hung ? bearing.steelLevelMm - structureMm - strut.bottomMm : strut.bottomMm - (bearing.steelLevelMm + structureMm);
  if (!(lengthMm >= 0))
    return {
      code: trapeze.reference === undefined ? 'HSP_NO_STEEL' : 'HSP_REFERENCE_SIDE',
      reason: `${side} ${hung ? 'rod' : 'post'} does not fit between the strut and ${bearing.label} (${+lengthMm.toFixed(3)} mm)`,
    };
  return { side, xy, bearing, lengthMm };
}

/** The trapeze as it is in `doc` (`bars` = the steel of `doc`, passed in so a batch reads it once). */
export function resolveTrapeze(doc: CadDocument, trapeze: PlacedTrapeze, bars: readonly SteelBar[]): ResolvedTrapeze | UnresolvedTrapeze {
  const strut = catalogRows(doc, trapeze.strut)[0];
  if (strut === undefined) return fail(trapeze, 'HSP_TRAPEZE_STRUT', `no catalogue row of strut type ${trapeze.strut}`);
  const structure = trapeze.structureType === undefined ? undefined : catalogRows(doc, trapeze.structureType)[0];
  if (trapeze.structureType !== undefined && structure === undefined)
    return fail(trapeze, 'HSP_NO_COMPONENT_FOR_SIZE', `no catalogue row of structure part type ${trapeze.structureType}`);
  const crossing = crossServices(doc, trapeze);
  if ('ok' in crossing) return crossing;
  const { stations, axis, origin } = crossing;
  const sMin = minOf(stations.map((station) => station.s));
  const sMax = maxOf(stations.map((station) => station.s));
  const leftS = trapeze.firstOffsetMm === undefined ? (sMin + sMax) / 2 - trapeze.spanMm / 2 : sMin - trapeze.firstOffsetMm;
  const services: ResolvedService[] = stations.map((station, index) => ({
    index,
    service: trapeze.services[index] as TrapezeService,
    carrier: station.carrier,
    alongMm: station.alongMm,
    xMm: station.s - leftS,
  }));
  const outside = services.find((item) => item.xMm < -1e-6 || item.xMm > trapeze.spanMm + 1e-6);
  if (outside !== undefined)
    return fail(
      trapeze,
      'HSP_TRAPEZE_SPAN',
      `service ${outside.index + 1} sits ${+outside.xMm.toFixed(3)} mm from the left rod, outside the ${trapeze.spanMm} mm span`,
    );
  const load = trapeze.pointLoads.find((item) => item.positionMm < 0 || item.positionMm > trapeze.spanMm);
  if (load !== undefined)
    return fail(trapeze, 'HSP_TRAPEZE_SPAN', `point load at ${load.positionMm} mm is outside the ${trapeze.spanMm} mm span`);
  const touching = services.find((a) =>
    services.some((b) => b.index > a.index && Math.abs(b.xMm - a.xMm) < a.carrier.halfWidthMm + b.carrier.halfWidthMm),
  );
  if (touching !== undefined)
    return fail(trapeze, 'HSP_TRAPEZE_GEOMETRY', `service ${touching.index + 1} overlaps another service on the strut`);
  const topMm = minOf(services.map((item) => item.carrier.point[2] - item.carrier.halfDepthMm));
  const bottomMm = topMm - (strut.row.heightMm ?? DEFAULT_STRUT_MM);
  const structureMm = partHeight(structure);
  const xyAt = (x: number): [number, number] => [origin[0] + axis[0] * (leftS + x), origin[1] + axis[1] * (leftS + x)];
  const left = rodAt(doc, bars, trapeze, 'left', xyAt(0), { topMm, bottomMm }, structureMm);
  if (!('side' in left)) return fail(trapeze, left.code, left.reason);
  const right = rodAt(doc, bars, trapeze, 'right', xyAt(trapeze.spanMm), { topMm, bottomMm }, structureMm);
  if (!('side' in right)) return fail(trapeze, right.code, right.reason);
  return {
    ok: true,
    trapeze,
    strut,
    ...(structure === undefined ? {} : { structure }),
    axis,
    topMm,
    bottomMm,
    services,
    rods: [left, right],
    maxDn: maxOf(services.map((item) => item.carrier.dn)),
  };
}

/** Build height of a catalogue part along the load path, mm (0 for no part or a row without `heightMm`). */
export const partHeight = (entry: CatalogRow | undefined): number =>
  entry === undefined || entry.row.heightMm === undefined ? 0 : entry.row.heightMm;
