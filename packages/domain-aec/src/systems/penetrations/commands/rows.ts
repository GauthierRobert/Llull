/** Serialised crossings and provisions of the penetration commands' `data` (mm, rounded to 1e-3). */

import { round } from '../../../shared/numeric';
import type { Vec3 } from '@core/model/vectors';
import type { Crossing } from '../crossings';
import type { Provision } from '../model';

const r3 = (value: number): number => round(value, 3);
const vec = (value: Vec3): Vec3 => [r3(value[0]), r3(value[1]), r3(value[2])];

export function crossingRow(crossing: Crossing): Record<string, unknown> {
  return {
    key: crossing.key,
    sourceId: crossing.sourceId,
    sourceKind: crossing.sourceKind,
    hostId: crossing.hostId,
    hostKind: crossing.hostKind,
    hostMark: crossing.hostMark,
    point: vec(crossing.point),
    axis: crossing.axis.map((value) => round(value, 6)),
    thicknessMm: r3(crossing.thicknessMm),
    shape: crossing.shape,
    bareSizeMm: [r3(2 * crossing.bareHalf[0]), r3(2 * crossing.bareHalf[1])],
    outerSizeMm: [r3(2 * crossing.outerHalf[0]), r3(2 * crossing.outerHalf[1])],
    insulationMm: r3(crossing.insulationMm),
    status: crossing.status,
    provisionId: crossing.provisionId ?? null,
    ...(crossing.status === 'unopened' ? { code: 'SVC_UNOPENED_CROSSING' } : {}),
  };
}

export function provisionRow(provision: Provision): Record<string, unknown> {
  const round2 = provision.shape === 'round';
  return {
    id: provision.id,
    type: provision.type,
    status: provision.status,
    sourceId: provision.sourceId,
    hostId: provision.hostId,
    serviceKind: provision.serviceKind,
    crossingKey: provision.crossingKey,
    clearanceMm: provision.clearanceMm,
    shape: provision.shape,
    ...(round2
      ? { innerDiameterMm: provision.sizeMm[0] }
      : { innerWidthMm: provision.sizeMm[0], innerHeightMm: provision.sizeMm[1] }),
    sizeMm: [...provision.sizeMm],
    sleeveLengthMm: provision.sleeveLengthMm,
    point: vec(provision.point),
    requiredRatingMin: provision.requiredRatingMin ?? null,
    firestop: provision.firestop ?? null,
    realized: provision.realized ?? null,
  };
}
