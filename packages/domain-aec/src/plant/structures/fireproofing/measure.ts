/**
 * Derived quantities of a fireproofing record (FR-S3P-17, TR-S3P-07), computed from the host on every read so a moved / resized host re-derives them.
 * Hosts: steel members (any catalogue section), the skirt and the legs of a parametric vessel.
 * @invariant box cross-section = enclosing rectangle (h + 2t)(b + 2t) minus the section (steel area; gross outline for hollow sections); contour = outline perimeter x t + pi t^2 (rounded offset), capped at the box; volume = cross-section x fireproofed length
 */

import type { CadDocument } from '@core/model/types';
import type { EquipmentElement, SteelMemberElement } from '@aec/building/types';
import { distance3 } from '@lib/vec3';
import { getBuilding } from '../../../building/model';
import { findProfile, type SteelProfile } from '../../../steel/profiles';
import { resolveVessel, skirtRadii } from '../../equipment/geometry/vesselFrame';
import type { VesselTemplate } from '../../equipment/plantData';
import type { FireproofingRecord, FireproofingType } from './model';

export interface FireproofingMeasure {
  readonly id: string;
  readonly hostId: string;
  readonly hostKind: 'member' | 'skirt' | 'legs';
  readonly mark: string;
  readonly type: FireproofingType;
  readonly thicknessMm: number;
  readonly rating: string | null;
  readonly condition: FireproofingRecord['condition'];
  readonly zoneTopMm: number | null;
  /** Host length (member axis, skirt / leg height), mm. */
  readonly lengthMm: number;
  readonly fireproofedLengthMm: number;
  /** Protection cross-section (all legs together), mm2. */
  readonly areaMm2: number;
  /** Outer surface of the protection, mm2. */
  readonly surfaceAreaMm2: number;
  readonly volumeM3: number;
  readonly massKg: number;
  readonly densityKgM3: number;
}

export type MeasureResult = { readonly ok: true; readonly measure: FireproofingMeasure } | { readonly ok: false; readonly reason: string };

const HOLLOW: ReadonlySet<SteelProfile['shape']> = new Set(['SHS', 'RHS', 'CHS']);

/** Cross-section and outer perimeter of the protection of one section, mm2 / mm. */
export function sectionProtection(profile: SteelProfile, type: FireproofingType, t: number): { area: number; outer: number } {
  const [h, b] = [profile.h, profile.b];
  const boxArea =
    (h + 2 * t) * (b + 2 * t) - (HOLLOW.has(profile.shape) ? (profile.shape === 'CHS' ? (Math.PI * h * h) / 4 : h * b) : profile.area);
  const boxOuter = 2 * (h + 2 * t + b + 2 * t);
  if (type === 'box') return { area: boxArea, outer: boxOuter };
  const contourArea = profile.perimeter * t + Math.PI * t * t;
  return contourArea < boxArea ? { area: contourArea, outer: profile.perimeter + 2 * Math.PI * t } : { area: boxArea, outer: boxOuter };
}

/** Fraction of an axis from z `a` to `b` that lies at or below `top` (1 without a zone). */
function zoneFraction(a: number, b: number, top: number | undefined): number {
  if (top === undefined) return 1;
  const [low, high] = [Math.min(a, b), Math.max(a, b)];
  if (high - low < 1e-9) return low <= top ? 1 : 0;
  return Math.min(1, Math.max(0, (top - low) / (high - low)));
}

function finish(
  record: FireproofingRecord,
  host: Pick<FireproofingMeasure, 'hostKind' | 'mark' | 'lengthMm'>,
  fireproofedLengthMm: number,
  areaMm2: number,
  outerMm: number,
): MeasureResult {
  const volumeM3 = (areaMm2 * fireproofedLengthMm) / 1e9;
  return {
    ok: true,
    measure: {
      id: record.id,
      hostId: record.hostId,
      ...host,
      type: record.type,
      thicknessMm: record.thicknessMm,
      rating: record.rating ?? null,
      condition: record.condition,
      zoneTopMm: record.zoneTopMm ?? null,
      fireproofedLengthMm,
      areaMm2,
      surfaceAreaMm2: outerMm * fireproofedLengthMm,
      volumeM3,
      massKg: volumeM3 * record.densityKgM3,
      densityKgM3: record.densityKgM3,
    },
  };
}

function memberMeasure(doc: CadDocument, member: SteelMemberElement, record: FireproofingRecord): MeasureResult {
  const profile = findProfile(member.profile);
  const level = getBuilding(doc).levels[member.levelId];
  if (profile === undefined || level === undefined) return { ok: false, reason: `member ${member.id} has no catalogue section or level` };
  const length = distance3(member.end, member.start);
  const fraction = zoneFraction(level.elevation + member.start[2], level.elevation + member.end[2], record.zoneTopMm);
  const { area, outer } = sectionProtection(profile, record.type, record.thicknessMm);
  return finish(record, { hostKind: 'member', mark: member.mark, lengthMm: length }, length * fraction, area, outer);
}

function supportMeasure(doc: CadDocument, equipment: EquipmentElement, record: FireproofingRecord): MeasureResult {
  const template = equipment.plant?.template;
  if (template?.kind !== 'vessel') return { ok: false, reason: `equipment ${equipment.id} is not a parametric vessel` };
  const geometry = resolveVessel(template as VesselTemplate);
  if ('error' in geometry) return { ok: false, reason: `vessel ${equipment.id} does not resolve` };
  const { support } = template;
  const level = getBuilding(doc).levels[equipment.levelId];
  const base = level?.elevation ?? 0;
  const t = record.thicknessMm;
  if (support.type === 'skirt') {
    const { outer } = skirtRadii(geometry, support.thickness);
    const fraction = zoneFraction(base, base + support.height, record.zoneTopMm);
    const area = Math.PI * ((outer + t) * (outer + t) - outer * outer);
    return finish(
      record,
      { hostKind: 'skirt', mark: equipment.mark, lengthMm: support.height },
      support.height * fraction,
      area,
      2 * Math.PI * (outer + t),
    );
  }
  if (support.type === 'legs') {
    const w = support.legWidth;
    const box = record.type === 'box' || t * 2 >= w;
    const area = box ? (w + 2 * t) * (w + 2 * t) - w * w : 4 * w * t + Math.PI * t * t;
    const outerPerLeg = box ? 4 * (w + 2 * t) : 4 * w + 2 * Math.PI * t;
    const fraction = zoneFraction(base, base + support.height, record.zoneTopMm);
    return finish(
      record,
      { hostKind: 'legs', mark: equipment.mark, lengthMm: support.height },
      support.height * fraction,
      area * support.count,
      outerPerLeg * support.count,
    );
  }
  return { ok: false, reason: `vessel ${equipment.id} has ${support.type} supports: only a skirt or legs can be fireproofed` };
}

/** The quantities of `record`, or why its host cannot carry them (host gone, wrong kind). */
export function measureFireproofing(doc: CadDocument, record: FireproofingRecord): MeasureResult {
  const host = getBuilding(doc).elements[record.hostId];
  if (host?.category === 'member') return memberMeasure(doc, host, record);
  if (host?.category === 'equipment') return supportMeasure(doc, host, record);
  return { ok: false, reason: `host ${record.hostId} is not a steel member or equipment` };
}
