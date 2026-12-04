/** Lookups and the data shape of a conveyor shared by the conveyor commands. */

import { powInt } from '@lib/powInt';
import type { Vec3 } from '@core/model/vectors';
import type { Analysis } from './analysis';
import { conveyorsOf, type ChuteRecord, type ConveyorRecord, type MaterialHandlingSlice } from './model';
import { chutesOf } from './model';

/**
 * The mark an add command gives its record: the requested mark (an existing record of that mark is replaced), else the first free `<prefix>-<n>` among the marks and ids of `records`.
 * A requested mark that is the id of ANOTHER record is a conflict.
 */
export function markFor<T extends { readonly id: string; readonly mark: string }>(
  records: readonly T[],
  requested: string | undefined,
  prefix: string,
): { readonly mark: string; readonly existing: T | undefined } | { readonly conflict: string } {
  if (requested !== undefined) {
    const existing = records.find((record) => record.mark === requested);
    if (existing !== undefined) return { mark: requested, existing };
    const holder = records.find((record) => record.id === requested);
    return holder === undefined
      ? { mark: requested, existing: undefined }
      : { conflict: `the mark ${requested} is the id of another record (${holder.mark})` };
  }
  const taken = new Set(records.flatMap((record) => [record.mark, record.id]));
  let n = 1;
  while (taken.has(`${prefix}-${n}`)) n += 1;
  return { mark: `${prefix}-${n}`, existing: undefined };
}

const round = (value: number, places = 3): number => Math.round(value * powInt(10, places)) / powInt(10, places);

/** The conveyor with this id or mark. */
export const findConveyor = (slice: MaterialHandlingSlice, ref: string): ConveyorRecord | undefined =>
  conveyorsOf(slice).find((record) => record.id === ref || record.mark === ref);

/** The chute with this id or mark. */
export const findChute = (slice: MaterialHandlingSlice, ref: string): ChuteRecord | undefined =>
  chutesOf(slice).find((record) => record.id === ref || record.mark === ref);

const point = (value: Vec3): number[] => value.map((entry) => round(entry, 1));

/** The data of one analysed conveyor: path, belt cross-section, capacity, ports and findings. */
export function conveyorData(analysis: Analysis): Record<string, unknown> {
  const { record, path, section, capacity } = analysis;
  const first = path.stations[0];
  const last = path.stations[path.stations.length - 1];
  return {
    id: record.id,
    mark: record.mark,
    lengthMm: round(path.lengthMm, 1),
    riseMm: round(path.riseMm, 1),
    maxSlopeDeg: round(path.maxSlopeDeg, 3),
    belt: { widthMm: record.beltWidthMm, troughDeg: record.troughDeg, speedMs: record.beltSpeedMs, material: record.material },
    crossSection: {
      loadedWidthMm: round(section.loadedWidthMm, 2),
      rollLengthMm: round(section.rollLengthMm, 2),
      trapezoidMm2: round(section.trapezoidMm2, 1),
      surchargeMm2: round(section.surchargeMm2, 1),
      areaMm2: round(section.areaMm2, 1),
      troughDepthMm: round(section.troughDepthMm, 2),
    },
    capacity: {
      tph: round(capacity.tph, 2),
      m3h: round(capacity.volumeM3h, 2),
      loadKgPerM: round(capacity.massPerMetreKg, 3),
      inclinationFactor: round(capacity.k, 4),
    },
    ports: {
      inlet: { at: 'tail', point: point(first?.point ?? record.origin), slopeDeg: round(first?.slopeDeg ?? 0, 3) },
      discharge: { at: 'head', point: point(last?.point ?? record.origin), slopeDeg: round(analysis.headSlopeDeg, 3) },
    },
    headPulley: { centre: point(analysis.headCentre), diameterMm: record.headPulleyDiameterMm },
    driveKw: record.driveKw,
    findings: analysis.findings,
  };
}
