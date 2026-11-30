/** Load-time validation of the optional `measurements` slice (EN7): ids, kinds, reference shapes and counts, labels. */

import { isRecord } from '../../lib/isRecord';
import { isReservedKey } from '../../lib/reservedKey';
import { MAX_LABEL_LENGTH, MAX_MEASUREMENTS, MEASUREMENT_ARITY, MEASUREMENT_KINDS, type MeasurementKind } from '../../model/measurements';

const ENTRY_KEYS: readonly string[] = ['id', 'kind', 'refs', 'label'];
const ID = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/;

const isKind = (value: unknown): value is MeasurementKind => MEASUREMENT_KINDS.some((kind) => kind === value);
const isFiniteVec3 = (value: unknown): boolean =>
  Array.isArray(value) && value.length === 3 && value.every((n) => typeof n === 'number' && Number.isFinite(n));

function refProblem(at: string, ref: unknown): string | null {
  if (!isRecord(ref)) return `${at} must be an object`;
  const keys = Object.keys(ref);
  if (keys.length === 1 && keys[0] === 'entityId')
    return typeof ref['entityId'] === 'string' && ref['entityId'] !== '' ? null : `${at}.entityId must be a non-empty string`;
  if (keys.length === 1 && keys[0] === 'point') return isFiniteVec3(ref['point']) ? null : `${at}.point must be 3 finite numbers`;
  return `${at} must be exactly {entityId} or {point}`;
}

function measurementProblem(id: string, entry: unknown): string | null {
  const at = `measurements['${id}']`;
  if (isReservedKey(id) || !ID.test(id)) return `${at}: the id must match ${ID.source} and not be a reserved JavaScript property name`;
  if (!isRecord(entry) || entry['id'] !== id) return `${at} must be an object whose id is '${id}'`;
  const stray = Object.keys(entry).find((key) => !ENTRY_KEYS.includes(key));
  if (stray !== undefined) return `${at}.${stray} is not a measurement field (allowed: ${ENTRY_KEYS.join(', ')})`;
  const kind = entry['kind'];
  if (!isKind(kind)) return `${at}.kind must be one of ${MEASUREMENT_KINDS.join(', ')}`;
  const label = entry['label'];
  if (label !== undefined && (typeof label !== 'string' || label.length > MAX_LABEL_LENGTH))
    return `${at}.label must be a string of at most ${MAX_LABEL_LENGTH} characters`;
  const refs = entry['refs'];
  const { min, max } = MEASUREMENT_ARITY[kind];
  if (!Array.isArray(refs) || refs.length < min || refs.length > max)
    return `${at}.refs must be a list of ${min}..${max} references for a ${kind}`;
  for (const [index, ref] of refs.entries()) {
    const problem = refProblem(`${at}.refs[${index}]`, ref);
    if (problem !== null) return problem;
  }
  return null;
}

/** Problems of the optional `measurements` field of a raw document (absent is valid). */
export function measurementProblems(doc: Record<string, unknown>): string[] {
  const stored = doc['measurements'];
  if (stored === undefined) return [];
  if (!isRecord(stored)) return ['measurements must be an object keyed by measurement id'];
  const ids = Object.keys(stored);
  const problems: string[] = ids.length > MAX_MEASUREMENTS ? [`measurements holds ${ids.length} entries (limit ${MAX_MEASUREMENTS})`] : [];
  for (const id of ids.slice(0, MAX_MEASUREMENTS)) {
    const problem = measurementProblem(id, stored[id]);
    if (problem !== null) problems.push(problem);
  }
  return problems;
}
