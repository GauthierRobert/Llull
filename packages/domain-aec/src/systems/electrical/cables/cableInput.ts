/** One cable as an agent writes it (add_cable params, import_cable_list rows, CSV records) -> a `Cable` without id, or the refusal. */

import type { CadDocument } from '@core/model/types';
import { isRecord } from '@lib/isRecord';
import { SEGREGATION_CLASSES, type Cable, type CableEnd, type SegregationClass } from '../model';
import { endPoint } from './ends';

export type CableDraft = Omit<Cable, 'id'>;
export type CableRefusal = {
  readonly ok: false;
  readonly code: 'ELC_CABLE_DATA_MISSING' | 'ELC_CABLE_END_UNKNOWN';
  readonly reason: string;
};

const isPoint = (value: unknown): value is [number, number, number] =>
  Array.isArray(value) && value.length === 3 && value.every((v) => typeof v === 'number' && Number.isFinite(v));

/** A cable end from a tag string, a [x, y, z] point or `{ equipment?, point? }`; null when it is none of these. */
function parseEnd(raw: unknown): CableEnd | null {
  if (typeof raw === 'string') return raw.trim() === '' ? null : { equipment: raw.trim() };
  if (isPoint(raw)) return { point: raw };
  if (!isRecord(raw)) return null;
  const equipment = typeof raw['equipment'] === 'string' && raw['equipment'].trim() !== '' ? raw['equipment'].trim() : undefined;
  if (raw['point'] !== undefined && !isPoint(raw['point'])) return null;
  const point = isPoint(raw['point']) ? raw['point'] : undefined;
  if (equipment === undefined && point === undefined) return null;
  return { ...(equipment === undefined ? {} : { equipment }), ...(point === undefined ? {} : { point }) };
}

const positive = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value > 0;

/** Validates one cable record against the document (equipment tags must exist); nothing is defaulted. */
export function cableDraftOf(
  doc: CadDocument,
  raw: Record<string, unknown>,
): { readonly ok: true; readonly cable: CableDraft } | CableRefusal {
  const tag = typeof raw['tag'] === 'string' ? raw['tag'].trim() : '';
  const missing = [
    tag === '' ? 'tag' : '',
    positive(raw['odMm']) ? '' : 'odMm (> 0)',
    positive(raw['bendFactor']) ? '' : 'bendFactor (> 0)',
    SEGREGATION_CLASSES.includes(raw['segregation'] as SegregationClass) ? '' : `segregation (one of ${SEGREGATION_CLASSES.join(', ')})`,
  ].filter((name) => name !== '');
  if (missing.length > 0)
    return {
      ok: false,
      code: 'ELC_CABLE_DATA_MISSING',
      reason: `cable ${tag === '' ? '?' : tag}: missing or invalid ${missing.join(', ')}`,
    };
  if (raw['kgPerM'] !== undefined && !positive(raw['kgPerM']))
    return { ok: false, code: 'ELC_CABLE_DATA_MISSING', reason: `cable ${tag}: kgPerM must be > 0 when given` };
  const ends: CableEnd[] = [];
  for (const side of ['from', 'to'] as const) {
    const end = parseEnd(raw[side]);
    if (end === null)
      return {
        ok: false,
        code: 'ELC_CABLE_END_UNKNOWN',
        reason: `cable ${tag}: ${side}: give an equipment tag, a [x, y, z] point or { equipment, point }`,
      };
    const resolved = endPoint(doc, end);
    if (!resolved.ok) return { ok: false, code: 'ELC_CABLE_END_UNKNOWN', reason: `cable ${tag}: ${side}: ${resolved.reason}` };
    ends.push(end);
  }
  return {
    ok: true,
    cable: {
      tag,
      odMm: raw['odMm'] as number,
      bendFactor: raw['bendFactor'] as number,
      segregation: raw['segregation'] as SegregationClass,
      ...(raw['kgPerM'] === undefined ? {} : { kgPerM: raw['kgPerM'] as number }),
      ...(typeof raw['type'] === 'string' && raw['type'] !== '' ? { type: raw['type'] } : {}),
      from: ends[0] as CableEnd,
      to: ends[1] as CableEnd,
    },
  };
}
